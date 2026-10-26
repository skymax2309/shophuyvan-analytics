import { ensureWebsitePublicationTables } from './schema.js'
import { resolveWebsiteSource } from './website-source-config.js'
import {
  buildProductRootBackfillPlan,
  computeRootInventory,
  planSourceLink
} from './root-planner.js'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function actorId(actor = {}) {
  return cleanText(actor?.username || actor?.id || actor?.user_name || actor || 'system').slice(0, 160)
}

function safeJson(value) {
  try {
    return JSON.stringify(value ?? [])
  } catch {
    return '[]'
  }
}

function sourceLinkId(platform, shop, itemId) {
  const safe = `${platform}_${shop}_${itemId}`.replace(/[^a-zA-Z0-9_-]+/g, '_')
  return `src_${safe}`.slice(0, 220)
}

let bootstrapInFlight = null

export function slugifyWebsiteProduct(value, rootId = '') {
  const normalized = cleanText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
  const suffix = cleanText(rootId).replace(/[^a-zA-Z0-9]/g, '').slice(-6).toLowerCase()
  return `${normalized || 'san-pham'}${suffix ? `-${suffix}` : ''}`.slice(0, 120)
}

async function runBatches(env, statements, size = 50) {
  for (let index = 0; index < statements.length; index += size) {
    await env.DB.batch(statements.slice(index, index + size))
  }
}

async function loadProducts(env) {
  const { results } = await env.DB.prepare(`
    SELECT sku, product_name, description, video_url, images, image_url,
           stock, stock_main, stock_sub, is_parent, parent_sku, is_combo, combo_items
    FROM products
    ORDER BY sku
  `).all()
  return results || []
}

async function loadActiveMemberships(env) {
  const { results } = await env.DB.prepare(`
    SELECT membership_id, root_id, sku, member_role, status
    FROM product_root_members
    WHERE status = 'active'
    ORDER BY root_id, sku
  `).all()
  return results || []
}

export async function backfillProductRoots(env, actor = {}) {
  await ensureWebsitePublicationTables(env)
  const products = await loadProducts(env)
  const existingMemberships = await loadActiveMemberships(env)
  const plan = await buildProductRootBackfillPlan(products, existingMemberships)
  const by = actorId(actor)
  const statements = []
  for (const group of plan.groups) {
    statements.push(env.DB.prepare(`
      INSERT OR IGNORE INTO product_roots
        (root_id, root_kind, status, created_by, updated_by, created_at, updated_at)
      VALUES (?, ?, 'active', ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
    `).bind(group.root_id, group.root_kind, by, by))
  }
  for (const member of plan.members) {
    statements.push(env.DB.prepare(`
      INSERT OR IGNORE INTO product_root_members
        (membership_id, root_id, sku, member_role, status, linked_by, linked_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
    `).bind(member.membership_id, member.root_id, member.sku, member.member_role, by))
  }
  await runBatches(env, statements)
  await env.DB.prepare(`
    INSERT OR IGNORE INTO website_product_profiles
      (root_id, publication_status, version, created_by, updated_by, created_at, updated_at)
    SELECT root_id, 'draft', 1, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours')
    FROM product_roots
    WHERE status = 'active'
  `).bind(by, by).run()

  const coverage = await env.DB.prepare(`
    SELECT
      COUNT(*) AS total_products,
      SUM(CASE WHEN membership.root_id IS NOT NULL THEN 1 ELSE 0 END) AS mapped_products,
      SUM(CASE WHEN membership.root_id IS NULL THEN 1 ELSE 0 END) AS unmapped_products
    FROM products product
    LEFT JOIN product_root_members membership
      ON TRIM(REPLACE(membership.sku, char(160), ' ')) = TRIM(REPLACE(product.sku, char(160), ' ')) COLLATE BINARY
     AND membership.status = 'active'
  `).first()
  return {
    ok: true,
    created_roots: plan.groups.length,
    created_memberships: plan.members.length,
    already_mapped: plan.already_mapped,
    conflicts: plan.conflicts,
    coverage: {
      total_products: Number(coverage?.total_products || 0),
      mapped_products: Number(coverage?.mapped_products || 0),
      unmapped_products: Number(coverage?.unmapped_products || 0)
    }
  }
}

export async function listProductRootBackfillConflicts(env) {
  await ensureWebsitePublicationTables(env)
  const plan = await buildProductRootBackfillPlan(
    await loadProducts(env),
    await loadActiveMemberships(env)
  )
  return {
    conflicts: plan.conflicts,
    conflict_count: plan.conflicts.length,
    unmapped_skus: plan.conflicts.flatMap(conflict => conflict.unmapped_skus || [])
  }
}

async function tableExists(env, tableName) {
  const row = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
    .bind(tableName).first()
  return Boolean(row?.name)
}

async function loadMarketplaceListings(env) {
  if (!await tableExists(env, 'marketplace_product_knowledge')) return []
  const { results } = await env.DB.prepare(`
    SELECT platform, shop, shop_id, platform_item_id, product_name, item_sku,
           variations, item_status, last_seen_at, updated_at
    FROM marketplace_product_knowledge
    WHERE COALESCE(platform, '') != ''
      AND COALESCE(shop, '') != ''
      AND COALESCE(platform_item_id, '') != ''
    ORDER BY CASE WHEN UPPER(COALESCE(item_status, 'NORMAL')) = 'NORMAL' THEN 0 ELSE 1 END,
             datetime(COALESCE(NULLIF(last_seen_at, ''), updated_at)) DESC,
             platform_item_id
  `).all()
  return results || []
}

export async function synchronizeWebsiteSourceLinks(env, options = {}, actor = {}) {
  await ensureWebsitePublicationTables(env)
  const selected = await resolveWebsiteSource(env, options)
  const shop = selected.listing_shop_key
  const selectedProvider = selected.provider_id
  const products = await loadProducts(env)
  const memberships = await loadActiveMemberships(env)
  const listings = await loadMarketplaceListings(env)
  const inventory = computeRootInventory(products, memberships)
  const by = actorId(actor)
  const statements = []
  const linkedRoots = new Set()
  const pinnedLinkedRoots = new Set()
  const counts = { linked: 0, pending: 0, ambiguous: 0 }
  let pinnedListings = 0

  for (const listing of listings) {
    const platform = cleanText(listing.platform).toLowerCase()
    const listingShop = cleanText(listing.shop)
    const isPinnedSource = platform === selectedProvider && listingShop.toLowerCase() === shop.toLowerCase()
    if (isPinnedSource) pinnedListings += 1
    const linkPlan = planSourceLink(listing, memberships)
    counts[linkPlan.relationship_status] += 1
    const id = sourceLinkId(platform, listingShop, listing.platform_item_id)
    statements.push(env.DB.prepare(`
      INSERT INTO website_product_source_links
        (source_link_id, root_id, platform, shop, shop_id, platform_item_id,
         relationship_status, source_listing_status, link_type,
         candidate_root_ids_json, matched_skus_json, last_seen_at,
         created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'exact_sku', ?, ?, ?, ?, ?,
              datetime('now', '+7 hours'), datetime('now', '+7 hours'))
      ON CONFLICT(platform, shop, platform_item_id) DO UPDATE SET
        root_id = CASE
          WHEN website_product_source_links.link_type = 'manual' THEN website_product_source_links.root_id
          WHEN excluded.root_id IS NULL AND website_product_source_links.root_id IS NOT NULL THEN website_product_source_links.root_id
          ELSE excluded.root_id
        END,
        relationship_status = CASE
          WHEN website_product_source_links.link_type = 'manual' THEN website_product_source_links.relationship_status
          WHEN excluded.root_id IS NULL AND website_product_source_links.root_id IS NOT NULL THEN 'needs_review'
          ELSE excluded.relationship_status
        END,
        source_listing_status = excluded.source_listing_status,
        candidate_root_ids_json = excluded.candidate_root_ids_json,
        matched_skus_json = excluded.matched_skus_json,
        last_seen_at = excluded.last_seen_at,
        updated_by = excluded.updated_by,
        updated_at = datetime('now', '+7 hours')
    `).bind(
      id,
      linkPlan.root_id,
      platform,
      listingShop,
      cleanText(listing.shop_id),
      cleanText(listing.platform_item_id),
      linkPlan.relationship_status,
      cleanText(listing.item_status || 'NORMAL').toUpperCase(),
      safeJson(linkPlan.candidate_root_ids),
      safeJson(linkPlan.matched_skus),
      cleanText(listing.last_seen_at || listing.updated_at),
      by,
      by
    ))
    if (linkPlan.root_id) linkedRoots.add(linkPlan.root_id)
    if (!isPinnedSource || !linkPlan.root_id || pinnedLinkedRoots.has(linkPlan.root_id)) continue
    pinnedLinkedRoots.add(linkPlan.root_id)
    const slug = slugifyWebsiteProduct(listing.product_name, linkPlan.root_id)
    statements.push(env.DB.prepare(`
      INSERT INTO website_product_profiles
        (root_id, primary_source_link_id, slug, publication_status, version,
         created_by, updated_by, created_at, updated_at)
      VALUES (?, ?, ?, 'published', 1, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
      ON CONFLICT(root_id) DO UPDATE SET
        primary_source_link_id = COALESCE(website_product_profiles.primary_source_link_id, excluded.primary_source_link_id),
        slug = COALESCE(website_product_profiles.slug, excluded.slug),
        publication_status = CASE
          WHEN website_product_profiles.primary_source_link_id IS NULL
           AND website_product_profiles.title_override IS NULL
           AND website_product_profiles.description_override IS NULL
           AND website_product_profiles.image_urls_override_json IS NULL
           AND website_product_profiles.video_url_override IS NULL
           AND website_product_profiles.category_id_override IS NULL
           AND website_product_profiles.version = 1
          THEN 'published'
          ELSE website_product_profiles.publication_status
        END,
        updated_at = website_product_profiles.updated_at
    `).bind(linkPlan.root_id, id, slug, by, by))
  }
  await runBatches(env, statements)

  const publicCandidates = [...pinnedLinkedRoots].filter(rootId => Number(inventory[rootId]?.available_stock || 0) > 0).length
  return {
    ok: true,
    shop,
    provider_id: selectedProvider,
    account_id: selected.account_id,
    channel_id: selected.channel_id,
    listings: listings.length,
    pinned_listings: pinnedListings,
    ...counts,
    roots_with_source: pinnedLinkedRoots.size,
    roots_with_marketplace_metrics: linkedRoots.size,
    roots_with_stock: publicCandidates
  }
}

async function runWebsitePublicationBootstrap(env, options = {}, actor = {}) {
  // Verify source configuration before any root or publication writes.
  await ensureWebsitePublicationTables(env)
  await resolveWebsiteSource(env, options)
  const roots = await backfillProductRoots(env, actor)
  const sources = await synchronizeWebsiteSourceLinks(env, options, actor)
  return { ok: true, roots, sources }
}

export async function bootstrapWebsitePublicationCore(env, options = {}, actor = {}) {
  if (bootstrapInFlight) return bootstrapInFlight
  bootstrapInFlight = runWebsitePublicationBootstrap(env, options, actor)
  try {
    return await bootstrapInFlight
  } finally {
    bootstrapInFlight = null
  }
}