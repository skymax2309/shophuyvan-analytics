import { ensureWebsitePublicationTables } from './schema.js'
import { computeRootInventory, warehouseSkuKey } from './root-planner.js'
import { slugifyWebsiteProduct, synchronizeWebsiteSourceLinks } from './root-core.js'
import { resolveWebsiteSource } from './website-source-config.js'
import {
  buildWebsiteRootMergePreview,
  createWebsiteRootMergeToken
} from './root-merge-planner.js'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function actorId(actor = {}) {
  return cleanText(actor?.username || actor?.id || actor?.user_name || actor || 'system').slice(0, 160)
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

function placeholders(values = []) {
  return values.map(() => '?').join(', ')
}

function changeCount(result = {}) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0) || 0
}

async function loadSource(env, sourceLinkId) {
  return env.DB.prepare(`
    SELECT link.*,
           knowledge.product_name,
           knowledge.item_status,
           knowledge.updated_at AS knowledge_updated_at
    FROM website_product_source_links link
    LEFT JOIN marketplace_product_knowledge knowledge
      ON LOWER(COALESCE(knowledge.platform, '')) = LOWER(COALESCE(link.platform, ''))
     AND LOWER(COALESCE(knowledge.shop, '')) = LOWER(COALESCE(link.shop, ''))
     AND knowledge.platform_item_id = link.platform_item_id
    WHERE link.source_link_id = ?
    LIMIT 1
  `).bind(sourceLinkId).first()
}

async function loadMergeRows(env, source) {
  const candidateRootIds = [...new Set([
    ...parseArray(source.candidate_root_ids_json),
    source.root_id
  ].map(cleanText).filter(Boolean))]
  if (!candidateRootIds.length) return { roots: [], members: [], profiles: [], sourceLinks: [] }
  const marks = placeholders(candidateRootIds)
  const [rootsResult, membersResult, profilesResult, sourceLinksResult, productsResult] = await Promise.all([
    env.DB.prepare(`SELECT * FROM product_roots WHERE root_id IN (${marks}) ORDER BY root_id`).bind(...candidateRootIds).all(),
    env.DB.prepare(`
      SELECT member.*, product.product_name
      FROM product_root_members member
      LEFT JOIN products product
        ON TRIM(REPLACE(product.sku, char(160), ' ')) = TRIM(REPLACE(member.sku, char(160), ' ')) COLLATE BINARY
      WHERE member.root_id IN (${marks}) AND member.status = 'active'
      ORDER BY member.root_id, member.sku
    `).bind(...candidateRootIds).all(),
    env.DB.prepare(`SELECT * FROM website_product_profiles WHERE root_id IN (${marks}) ORDER BY root_id`).bind(...candidateRootIds).all(),
    env.DB.prepare(`
      SELECT * FROM website_product_source_links
      WHERE root_id IN (${marks}) OR source_link_id = ?
      ORDER BY source_link_id
    `).bind(...candidateRootIds, source.source_link_id).all(),
    env.DB.prepare(`
      SELECT sku, stock, stock_main, stock_sub, is_combo, combo_items
      FROM products
    `).all()
  ])
  const roots = rootsResult.results || []
  const members = membersResult.results || []
  const profiles = profilesResult.results || []
  const sourceLinks = sourceLinksResult.results || []
  const products = productsResult.results || []
  const inventory = computeRootInventory(products, members)
  const stockByRootSku = new Map()
  for (const [rootId, item] of Object.entries(inventory)) {
    for (const row of item.member_stock || []) {
      stockByRootSku.set(`${rootId}:${warehouseSkuKey(row.sku)}`, Number(row.stock || 0))
    }
  }
  return {
    roots,
    profiles,
    sourceLinks,
    members: members.map(member => ({
      ...member,
      available_stock: stockByRootSku.get(`${member.root_id}:${warehouseSkuKey(member.sku)}`) || 0
    }))
  }
}

async function buildPreview(env, sourceLinkId) {
  const source = await loadSource(env, sourceLinkId)
  if (!source) throw new Error('WEBSITE_ROOT_MERGE_SOURCE_NOT_FOUND')
  const selected = await resolveWebsiteSource(env)
  if (cleanText(source.platform).toLowerCase() !== selected.provider_id ||
      cleanText(source.shop).toLowerCase() !== selected.listing_shop_key.toLowerCase() ||
      (cleanText(source.shop_id) && ![selected.account_id, selected.api_shop_id].filter(Boolean).includes(cleanText(source.shop_id)))) {
    throw new Error('WEBSITE_ROOT_MERGE_SOURCE_INVALID')
  }
  const rows = await loadMergeRows(env, source)
  const preview = buildWebsiteRootMergePreview({
    source: {
      ...source,
      item_status: source.item_status || source.source_listing_status,
      updated_at: source.knowledge_updated_at || source.last_seen_at || source.updated_at
    },
    roots: rows.roots,
    members: rows.members,
    profiles: rows.profiles
  })
  preview.preview_token = await createWebsiteRootMergeToken(preview)
  return { source, rows, preview }
}

export async function previewWebsiteRootMerge(env, sourceLinkId) {
  await ensureWebsitePublicationTables(env)
  const { preview } = await buildPreview(env, cleanText(sourceLinkId))
  return { ok: true, preview }
}

function mergeSnapshot(rows, source) {
  return JSON.stringify({
    source_link_id: cleanText(source.source_link_id),
    roots: rows.roots,
    members: rows.members.map(({ available_stock, product_name, ...member }) => member),
    profiles: rows.profiles,
    source_links: rows.sourceLinks
  })
}

export async function confirmWebsiteRootMerge(env, sourceLinkId, input = {}, actor = {}) {
  await ensureWebsitePublicationTables(env)
  if (input.confirm !== true) throw new Error('WEBSITE_ROOT_MERGE_CONFIRM_REQUIRED')
  const { source, rows, preview } = await buildPreview(env, cleanText(sourceLinkId))
  if (!preview.can_merge) throw new Error(preview.block_reason || 'WEBSITE_ROOT_MERGE_NOT_ALLOWED')
  if (cleanText(input.preview_token) !== preview.preview_token) throw new Error('WEBSITE_ROOT_MERGE_PREVIEW_STALE')
  const survivorRootId = cleanText(input.survivor_root_id || preview.survivor_root_id)
  if (survivorRootId !== preview.survivor_root_id) throw new Error('WEBSITE_ROOT_MERGE_SURVIVOR_INVALID')
  const absorbedRootIds = preview.absorbed_root_ids
  const allRootIds = [survivorRootId, ...absorbedRootIds]
  const by = actorId(actor)
  const mergeId = `merge_${crypto.randomUUID()}`
  const slug = slugifyWebsiteProduct(source.product_name, survivorRootId)
  const allRootMarks = placeholders(allRootIds)
  const absorbedMarks = placeholders(absorbedRootIds)
  const lockStatements = preview.roots.map(root => env.DB.prepare(`
    INSERT INTO product_root_merge_locks
      (root_id, merge_id, expected_profile_version, created_at)
    SELECT product_root.root_id, ?, ?, datetime('now', '+7 hours')
    FROM product_roots product_root
    JOIN website_product_profiles profile ON profile.root_id = product_root.root_id
    WHERE product_root.root_id = ?
      AND product_root.status = 'active'
      AND profile.version = ?
    ON CONFLICT(root_id) DO NOTHING
  `).bind(mergeId, Number(root.profile_version || 1), root.root_id, Number(root.profile_version || 1)))
  const eventStatementIndex = lockStatements.length
  const statements = [
    ...lockStatements,
    env.DB.prepare(`
      INSERT INTO product_root_merge_events
        (merge_id, source_link_id, survivor_root_id, absorbed_root_ids_json,
         preview_token, snapshot_json, status, created_by, created_at)
      SELECT ?, ?, ?, ?, ?, ?, 'confirmed', ?, datetime('now', '+7 hours')
      WHERE (SELECT COUNT(*) FROM product_root_merge_locks
             WHERE merge_id = ? AND root_id IN (${allRootMarks})) = ?
        AND (SELECT COUNT(*) FROM product_root_members
             WHERE root_id IN (${allRootMarks}) AND status = 'active') = ?
        AND EXISTS (
          SELECT 1 FROM website_product_source_links
          WHERE source_link_id = ? AND COALESCE(updated_at, '') = ?
        )
    `).bind(
      mergeId,
      source.source_link_id,
      survivorRootId,
      JSON.stringify(absorbedRootIds),
      preview.preview_token,
      mergeSnapshot(rows, source),
      by,
      mergeId,
      ...allRootIds,
      allRootIds.length,
      ...allRootIds,
      preview.member_count,
      source.source_link_id,
      cleanText(source.updated_at)
    ),
    env.DB.prepare(`
      UPDATE product_root_members
      SET root_id = ?,
          member_role = CASE WHEN member_role = 'parent' THEN 'parent' ELSE 'variant' END,
          linked_by = ?, updated_at = datetime('now', '+7 hours')
      WHERE root_id IN (${absorbedMarks}) AND status = 'active'
        AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
    `).bind(survivorRootId, by, ...absorbedRootIds, mergeId),
    env.DB.prepare(`
      UPDATE website_product_source_links
      SET root_id = ?, relationship_status = 'linked', link_type = 'confirmed_listing_group',
          candidate_root_ids_json = ?, updated_by = ?, updated_at = datetime('now', '+7 hours')
      WHERE source_link_id = ?
        AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
    `).bind(survivorRootId, JSON.stringify([survivorRootId]), by, source.source_link_id, mergeId),
    env.DB.prepare(`
      UPDATE product_roots
      SET root_kind = 'merged_group', status = 'active', merged_into_root_id = NULL,
          updated_by = ?, updated_at = datetime('now', '+7 hours')
      WHERE root_id = ?
        AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
    `).bind(by, survivorRootId, mergeId),
    env.DB.prepare(`
      UPDATE website_product_profiles
      SET primary_source_link_id = ?, slug = COALESCE(slug, ?),
          version = version + 1, updated_by = ?, updated_at = datetime('now', '+7 hours')
      WHERE root_id = ?
        AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
    `).bind(source.source_link_id, slug, by, survivorRootId, mergeId)
  ]
  if (absorbedRootIds.length) {
    statements.push(
      env.DB.prepare(`
        UPDATE product_roots
        SET status = 'merged', merged_into_root_id = ?, updated_by = ?, updated_at = datetime('now', '+7 hours')
        WHERE root_id IN (${absorbedMarks})
          AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
      `).bind(survivorRootId, by, ...absorbedRootIds, mergeId),
      env.DB.prepare(`
        INSERT OR IGNORE INTO website_product_slug_history
          (slug_history_id, root_id, slug, valid_from, reason, changed_by, created_at)
        SELECT 'slug_' || lower(hex(randomblob(16))), ?, slug, datetime('now', '+7 hours'), ?, ?, datetime('now', '+7 hours')
        FROM website_product_profiles
        WHERE root_id IN (${absorbedMarks}) AND COALESCE(slug, '') != ''
          AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
      `).bind(survivorRootId, `root_merge:${mergeId}`, by, ...absorbedRootIds, mergeId),
      env.DB.prepare(`
        UPDATE website_product_profiles
        SET primary_source_link_id = NULL, slug = NULL, publication_status = 'archived',
            version = version + 1, updated_by = ?, updated_at = datetime('now', '+7 hours')
        WHERE root_id IN (${absorbedMarks})
          AND EXISTS (SELECT 1 FROM product_root_merge_events WHERE merge_id = ? AND status = 'confirmed')
      `).bind(by, ...absorbedRootIds, mergeId)
    )
  }
  statements.push(env.DB.prepare(`DELETE FROM product_root_merge_locks WHERE merge_id = ?`).bind(mergeId))
  const results = await env.DB.batch(statements)
  if (!changeCount(results?.[eventStatementIndex])) throw new Error('WEBSITE_ROOT_MERGE_PREVIEW_STALE')
  let sourceRefresh = null
  try {
    sourceRefresh = await synchronizeWebsiteSourceLinks(env, {}, actor)
  } catch (error) {
    sourceRefresh = { ok: false, error: cleanText(error?.message || error) }
  }
  return {
    ok: true,
    merge_id: mergeId,
    root_id: survivorRootId,
    absorbed_root_ids: absorbedRootIds,
    source_refresh: sourceRefresh
  }
}