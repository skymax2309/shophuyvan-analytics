import { ensureWebsitePublicationTables } from './schema.js'
import { resolveWebsiteSource } from './website-source-config.js'
import { resolveInheritedValue, resolveWebsiteProductState, websiteStateIsPublic } from './profile-core.js'
import { computeRootInventory, warehouseSkuKey } from './root-planner.js'
import { slugifyWebsiteProduct } from './root-core.js'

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

function stateLabel(state) {
  return {
    published: 'Đang hiện',
    draft: 'Bản nháp',
    out_of_stock: 'Hết hàng',
    pending_link: 'Chờ liên kết',
    source_stale: 'Nguồn cũ',
    duplicate_suspected: 'Cần gộp phân loại',
    incomplete_content: 'Thiếu nội dung',
    archived: 'Đã lưu trữ'
  }[state] || 'Chưa sẵn sàng'
}

function fallbackMember(members = []) {
  return members.find(member => member.member_role === 'parent') ||
    members.find(member => member.member_role === 'primary') ||
    members.find(member => member.member_role === 'variant') ||
    members[0] || {}
}

export function composeWebsitePublicationRecord(input = {}) {
  const root = input.root || {}
  const profile = input.profile || {}
  const source = input.source || {}
  const sources = Array.isArray(input.sources) ? input.sources : (source.source_link_id ? [source] : [])
  const members = Array.isArray(input.members) ? input.members : []
  const inventory = input.inventory || { available_stock: 0, member_stock: [] }
  const mergeSuggestions = Array.isArray(input.mergeSuggestions) ? input.mergeSuggestions : []
  const fallback = fallbackMember(members)
  const sourceImages = parseArray(source.source_images)
  const manualImages = profile.image_urls_override_json === null || profile.image_urls_override_json === undefined
    ? null
    : parseArray(profile.image_urls_override_json)
  const effectiveTitle = resolveInheritedValue(
    profile.title_override,
    cleanText(source.source_product_name || fallback.product_name || fallback.sku)
  )
  const effectiveDescription = resolveInheritedValue(
    profile.description_override,
    cleanText(source.source_description || fallback.description)
  )
  const effectiveImages = resolveInheritedValue(
    manualImages,
    sourceImages.length ? sourceImages : parseArray(fallback.images || fallback.image_url).concat(cleanText(fallback.image_url) || []).filter(Boolean)
  )
  const effectiveVideoUrl = resolveInheritedValue(
    profile.video_url_override,
    cleanText(source.source_video_url || fallback.video_url)
  )
  const effectiveCategoryId = resolveInheritedValue(
    profile.category_id_override,
    cleanText(source.source_category_id)
  )
  const sourceRelationshipStatus = cleanText(source.relationship_status || 'pending')
  let state = resolveWebsiteProductState({
    root_status: root.status,
    publication_status: profile.publication_status,
    available_stock: inventory.available_stock,
    primary_source_link_id: profile.primary_source_link_id,
    source_relationship_status: sourceRelationshipStatus,
    source_listing_status: source.source_listing_status,
    effective_title: effectiveTitle
  })
  if (!cleanText(profile.primary_source_link_id) && mergeSuggestions.length) state = 'duplicate_suspected'
  const stockBySku = new Map((inventory.member_stock || []).map(item => [warehouseSkuKey(item.sku), Number(item.stock || 0)]))
  const variants = members
    .filter(member => member.member_role !== 'parent')
    .map(member => ({
      sku: cleanText(member.sku),
      name: cleanText(member.product_name || member.sku),
      image_url: cleanText(member.image_url),
      member_role: cleanText(member.member_role),
      available_stock: stockBySku.get(warehouseSkuKey(member.sku)) || 0,
      is_combo: Number(member.is_combo || 0) === 1
    }))
  const warnings = []
  if (state === 'pending_link') warnings.push('Chưa liên kết bài nguồn được cấu hình cho website.')
  if (state === 'source_stale') warnings.push('Bài nguồn không còn ở trạng thái đang bán; nội dung gần nhất vẫn được giữ.')
  if (state === 'duplicate_suspected') warnings.push('Nguồn đang khớp với nhiều sản phẩm gốc; cần xác nhận trước khi đăng.')
  if (state === 'out_of_stock') warnings.push('Nhà Kho hiện không còn tồn khả dụng nên website tự ẩn sản phẩm.')
  return {
    root_id: cleanText(root.root_id),
    root_kind: cleanText(root.root_kind || 'single'),
    root_status: cleanText(root.status || 'active'),
    merged_into_root_id: cleanText(root.merged_into_root_id),
    member_skus: members.map(member => cleanText(member.sku)).filter(Boolean),
    members,
    variants,
    available_stock: Number(inventory.available_stock || 0),
    effective_title: cleanText(effectiveTitle),
    effective_description: String(effectiveDescription ?? ''),
    effective_images: Array.isArray(effectiveImages) ? effectiveImages : [],
    effective_video_url: cleanText(effectiveVideoUrl),
    effective_category_id: cleanText(effectiveCategoryId),
    slug: cleanText(profile.slug) || slugifyWebsiteProduct(effectiveTitle || fallback.sku, root.root_id),
    publication_status: cleanText(profile.publication_status || 'draft'),
    version: Number(profile.version || 1),
    primary_source_link_id: cleanText(profile.primary_source_link_id),
    website_state: state,
    website_state_label: stateLabel(state),
    is_public: websiteStateIsPublic(state),
    warnings,
    merge_suggestions: mergeSuggestions.map(item => ({
      source_link_id: cleanText(item.source_link_id),
      platform_item_id: cleanText(item.platform_item_id),
      title: cleanText(item.source_product_name),
      listing_status: cleanText(item.source_listing_status || 'UNKNOWN'),
      candidate_root_ids: parseArray(item.candidate_root_ids_json),
      matched_skus: parseArray(item.matched_skus_json),
      images: parseArray(item.source_images)
    })),
    overrides: {
      title_override: profile.title_override ?? null,
      description_override: profile.description_override ?? null,
      image_urls_override: profile.image_urls_override_json === null || profile.image_urls_override_json === undefined
        ? null
        : parseArray(profile.image_urls_override_json),
      video_url_override: profile.video_url_override ?? null,
      category_id_override: profile.category_id_override ?? null
    },
    source: source.source_link_id ? {
      source_link_id: cleanText(source.source_link_id),
      platform: cleanText(source.platform),
      shop: cleanText(source.shop),
      shop_id: cleanText(source.shop_id),
      platform_item_id: cleanText(source.platform_item_id),
      relationship_status: sourceRelationshipStatus,
      listing_status: cleanText(source.source_listing_status || 'UNKNOWN'),
      link_type: cleanText(source.link_type),
      last_seen_at: cleanText(source.last_seen_at || source.source_updated_at),
      title: cleanText(source.source_product_name),
      description: cleanText(source.source_description),
      item_sku: cleanText(source.source_item_sku),
      images: sourceImages,
      variations: parseArray(source.source_variations),
      video_url: cleanText(source.source_video_url),
      category_id: cleanText(source.source_category_id)
    } : null,
    source_links: sources.filter(item => item.source_link_id).map(item => ({
      source_link_id: cleanText(item.source_link_id),
      platform: cleanText(item.platform),
      shop: cleanText(item.shop),
      platform_item_id: cleanText(item.platform_item_id),
      relationship_status: cleanText(item.relationship_status),
      listing_status: cleanText(item.source_listing_status || 'UNKNOWN')
    })),
    updated_at: cleanText(profile.updated_at || root.updated_at)
  }
}

async function loadPublicationRows(env) {
  const [rootsResult, membersResult, profilesResult, sourcesResult] = await Promise.all([
    env.DB.prepare(`SELECT root_id, root_kind, status, merged_into_root_id, updated_at FROM product_roots`).all(),
    env.DB.prepare(`
      SELECT member.membership_id, member.root_id, member.sku, member.member_role, member.status,
             product.product_name, product.description, product.video_url, product.images, product.image_url,
             product.stock, product.stock_main, product.stock_sub, product.is_parent,
             product.parent_sku, product.is_combo, product.combo_items
      FROM product_root_members member
      LEFT JOIN products product
        ON TRIM(REPLACE(product.sku, char(160), ' ')) = TRIM(REPLACE(member.sku, char(160), ' ')) COLLATE BINARY
      WHERE member.status = 'active'
      ORDER BY member.root_id, CASE member.member_role WHEN 'parent' THEN 0 WHEN 'primary' THEN 1 ELSE 2 END, member.sku
    `).all(),
    env.DB.prepare(`SELECT * FROM website_product_profiles`).all(),
    env.DB.prepare(`
      SELECT link.*,
             knowledge.product_name AS source_product_name,
             knowledge.description AS source_description,
             knowledge.video_url AS source_video_url,
             knowledge.images AS source_images,
             knowledge.category_id AS source_category_id,
             knowledge.item_sku AS source_item_sku,
             knowledge.variations AS source_variations,
             knowledge.updated_at AS source_updated_at
      FROM website_product_source_links link
      LEFT JOIN marketplace_product_knowledge knowledge
        ON LOWER(COALESCE(knowledge.platform, '')) = LOWER(COALESCE(link.platform, ''))
       AND LOWER(COALESCE(knowledge.shop, '')) = LOWER(COALESCE(link.shop, ''))
       AND knowledge.platform_item_id = link.platform_item_id
    `).all()
  ])
  return {
    roots: rootsResult.results || [],
    members: membersResult.results || [],
    profiles: profilesResult.results || [],
    sources: sourcesResult.results || []
  }
}

export async function loadWebsitePublicationRecords(env, options = {}) {
  if (options.ensure !== false) await ensureWebsitePublicationTables(env)
  const rows = await loadPublicationRows(env)
  const membersByRoot = new Map()
  for (const member of rows.members) {
    if (!membersByRoot.has(member.root_id)) membersByRoot.set(member.root_id, [])
    membersByRoot.get(member.root_id).push(member)
  }
  const profileByRoot = new Map(rows.profiles.map(profile => [profile.root_id, profile]))
  const sourceById = new Map(rows.sources.map(source => [source.source_link_id, source]))
  const linkedSourceByRoot = new Map()
  const sourcesByRoot = new Map()
  const mergeSuggestionsByRoot = new Map()
  for (const source of rows.sources) {
    if (source.root_id) {
      if (!sourcesByRoot.has(source.root_id)) sourcesByRoot.set(source.root_id, [])
      sourcesByRoot.get(source.root_id).push(source)
    }
    if (source.root_id && source.relationship_status === 'linked' && !linkedSourceByRoot.has(source.root_id)) {
      linkedSourceByRoot.set(source.root_id, source)
    }
    if (source.relationship_status === 'ambiguous') {
      for (const rootId of parseArray(source.candidate_root_ids_json)) {
        if (!mergeSuggestionsByRoot.has(rootId)) mergeSuggestionsByRoot.set(rootId, [])
        mergeSuggestionsByRoot.get(rootId).push(source)
      }
    }
  }
  const inventory = computeRootInventory(rows.members, rows.members)
  return rows.roots.map(root => {
    const profile = profileByRoot.get(root.root_id) || {}
    const source = sourceById.get(profile.primary_source_link_id) || linkedSourceByRoot.get(root.root_id) || {}
    return composeWebsitePublicationRecord({
      root,
      profile,
      source,
      sources: sourcesByRoot.get(root.root_id) || [],
      mergeSuggestions: mergeSuggestionsByRoot.get(root.root_id) || [],
      members: membersByRoot.get(root.root_id) || [],
      inventory: inventory[root.root_id] || { available_stock: 0, member_stock: [] }
    })
  })
}

export async function listWebsitePublicationProducts(env, options = {}) {
  let products = await loadWebsitePublicationRecords(env)
  const query = cleanText(options.q || options.query || options.search).toLowerCase()
  const status = cleanText(options.status || 'all').toLowerCase()
  if (query) {
    products = products.filter(product => [product.effective_title, product.slug, ...product.member_skus]
      .some(value => cleanText(value).toLowerCase().includes(query)))
  }
  if (status !== 'all') products = products.filter(product => product.website_state === status || product.publication_status === status)
  products.sort((left, right) => left.effective_title.localeCompare(right.effective_title, 'vi'))
  const limit = Math.min(Math.max(Number(options.limit || 500) || 500, 1), 1000)
  const sliced = products.slice(0, limit)
  const skuToRoot = {}
  for (const product of products) {
    for (const sku of product.member_skus) skuToRoot[sku] = product.root_id
  }
  const stateCounts = {}
  for (const product of products) stateCounts[product.website_state] = Number(stateCounts[product.website_state] || 0) + 1
  return {
    products: sliced,
    total: products.length,
    sku_to_root: skuToRoot,
    summary: {
      total_roots: products.length,
      public_products: products.filter(product => product.is_public).length,
      with_stock: products.filter(product => product.available_stock > 0).length,
      states: stateCounts
    }
  }
}

export async function getWebsitePublicationProduct(env, rootId) {
  const products = await loadWebsitePublicationRecords(env)
  return products.find(product => product.root_id === cleanText(rootId)) || null
}

export async function searchWebsiteSourceListings(env, options = {}) {
  await ensureWebsitePublicationTables(env)
  const selected = await resolveWebsiteSource(env, options)
  const shop = selected.listing_shop_key
  const query = cleanText(options.q || options.query)
  const like = `%${query.toLowerCase()}%`
  const limit = Math.min(Math.max(Number(options.limit || 30) || 30, 1), 80)
  const { results } = await env.DB.prepare(`
    SELECT knowledge.platform_item_id, knowledge.product_name, knowledge.item_sku,
           knowledge.images, knowledge.item_status, knowledge.last_seen_at,
           link.source_link_id, link.root_id, link.relationship_status, link.link_type,
           link.candidate_root_ids_json, link.matched_skus_json
    FROM marketplace_product_knowledge knowledge
    LEFT JOIN website_product_source_links link
      ON LOWER(link.platform) = ?
     AND LOWER(link.shop) = LOWER(knowledge.shop)
     AND link.platform_item_id = knowledge.platform_item_id
    WHERE LOWER(COALESCE(knowledge.platform, '')) = ?
      AND LOWER(COALESCE(knowledge.shop, '')) = LOWER(?)
      AND (? = '' OR LOWER(COALESCE(knowledge.product_name, '')) LIKE ? OR LOWER(COALESCE(knowledge.item_sku, '')) LIKE ? OR LOWER(COALESCE(knowledge.variations, '')) LIKE ? OR knowledge.platform_item_id LIKE ?)
    ORDER BY CASE WHEN UPPER(COALESCE(knowledge.item_status, 'NORMAL')) = 'NORMAL' THEN 0 ELSE 1 END,
             datetime(COALESCE(NULLIF(knowledge.last_seen_at, ''), knowledge.updated_at)) DESC
    LIMIT ?
  `).bind(selected.provider_id, selected.provider_id, shop, query, like, like, like, like, limit).all()
  return (results || []).map(row => ({
    ...row,
    images: parseArray(row.images),
    candidate_root_ids: parseArray(row.candidate_root_ids_json),
    matched_skus: parseArray(row.matched_skus_json)
  }))
}