import { ensureWebsitePublicationTables } from './schema.js'
import { resolveWebsiteSource } from './website-source-config.js'
import { slugifyWebsiteProduct } from './root-core.js'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function actorId(actor = {}) {
  return cleanText(actor?.username || actor?.id || actor?.user_name || actor || 'system').slice(0, 160)
}

function boundedText(value, limit, errorCode) {
  const text = String(value ?? '')
  if (text.length > limit) throw new Error(errorCode)
  return text.trim()
}

function normalizedImages(value) {
  if (value === null) return null
  if (!Array.isArray(value)) throw new Error('WEBSITE_PROFILE_IMAGES_INVALID')
  const images = [...new Set(value.map(cleanText).filter(Boolean))]
  if (images.length > 40) throw new Error('WEBSITE_PROFILE_IMAGES_LIMIT')
  for (const image of images) {
    let parsed
    try {
      parsed = new URL(image)
    } catch {
      throw new Error('WEBSITE_PROFILE_IMAGE_URL_INVALID')
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('WEBSITE_PROFILE_IMAGE_URL_INVALID')
  }
  return JSON.stringify(images)
}

export function normalizeWebsiteProfilePatch(input = {}) {
  const expectedVersion = Number(input.expected_version ?? input.version)
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error('WEBSITE_PROFILE_VERSION_REQUIRED')
  const changes = {}
  if (Object.hasOwn(input, 'title_override')) {
    changes.title_override = input.title_override === null
      ? null
      : boundedText(input.title_override, 500, 'WEBSITE_PROFILE_TITLE_LIMIT')
  }
  if (Object.hasOwn(input, 'description_override')) {
    changes.description_override = input.description_override === null
      ? null
      : boundedText(input.description_override, 60000, 'WEBSITE_PROFILE_DESCRIPTION_LIMIT')
  }
  if (Object.hasOwn(input, 'image_urls_override')) {
    changes.image_urls_override_json = normalizedImages(input.image_urls_override)
  }
  if (Object.hasOwn(input, 'video_url_override')) {
    changes.video_url_override = input.video_url_override === null
      ? null
      : boundedText(input.video_url_override, 1200, 'WEBSITE_PROFILE_VIDEO_LIMIT')
  }
  if (Object.hasOwn(input, 'category_id_override')) {
    changes.category_id_override = input.category_id_override === null
      ? null
      : boundedText(input.category_id_override, 120, 'WEBSITE_PROFILE_CATEGORY_LIMIT')
  }
  if (Object.hasOwn(input, 'slug')) {
    const slug = slugifyWebsiteProduct(input.slug)
    if (!slug) throw new Error('WEBSITE_PROFILE_SLUG_REQUIRED')
    changes.slug = slug
  }
  if (Object.hasOwn(input, 'publication_status')) {
    const status = cleanText(input.publication_status).toLowerCase()
    if (!['draft', 'published', 'archived'].includes(status)) throw new Error('WEBSITE_PROFILE_STATUS_INVALID')
    changes.publication_status = status
  }
  if (!Object.keys(changes).length) throw new Error('WEBSITE_PROFILE_CHANGES_REQUIRED')
  return { expected_version: expectedVersion, changes }
}

function changeCount(result = {}) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0) || 0
}

async function currentProfile(env, rootId) {
  return env.DB.prepare(`
    SELECT root_id, primary_source_link_id, title_override, description_override,
           image_urls_override_json, video_url_override, category_id_override,
           slug, publication_status, version, updated_at
    FROM website_product_profiles
    WHERE root_id = ?
    LIMIT 1
  `).bind(rootId).first()
}

export async function updateWebsiteProductProfile(env, rootId, input = {}, actor = {}) {
  await ensureWebsitePublicationTables(env)
  const id = cleanText(rootId)
  if (!id) throw new Error('WEBSITE_ROOT_REQUIRED')
  const normalized = normalizeWebsiteProfilePatch(input)
  const before = await currentProfile(env, id)
  if (!before) throw new Error('WEBSITE_PROFILE_NOT_FOUND')
  if (Number(before.version || 0) !== normalized.expected_version) {
    return { ok: false, status: 409, error: 'WEBSITE_PROFILE_VERSION_CONFLICT', current_version: Number(before.version || 0) }
  }

  const columns = Object.keys(normalized.changes)
  const values = columns.map(column => normalized.changes[column])
  const by = actorId(actor)
  let result
  try {
    result = await env.DB.prepare(`
      UPDATE website_product_profiles
      SET ${columns.map(column => `${column} = ?`).join(', ')},
          version = version + 1,
          updated_by = ?,
          updated_at = datetime('now', '+7 hours')
      WHERE root_id = ? AND version = ?
    `).bind(...values, by, id, normalized.expected_version).run()
  } catch (error) {
    if (String(error?.message || '').toLowerCase().includes('unique')) throw new Error('WEBSITE_PROFILE_SLUG_DUPLICATE')
    throw error
  }
  if (!changeCount(result)) {
    const current = await currentProfile(env, id)
    return { ok: false, status: 409, error: 'WEBSITE_PROFILE_VERSION_CONFLICT', current_version: Number(current?.version || 0) }
  }

  if (Object.hasOwn(normalized.changes, 'slug') && normalized.changes.slug !== before.slug) {
    if (before.slug) {
      await env.DB.prepare(`
        UPDATE website_product_slug_history
        SET valid_to = datetime('now', '+7 hours')
        WHERE root_id = ? AND slug = ? AND valid_to IS NULL
      `).bind(id, before.slug).run()
    }
    await env.DB.prepare(`
      INSERT OR IGNORE INTO website_product_slug_history
        (slug_history_id, root_id, slug, valid_from, reason, changed_by, created_at)
      VALUES (?, ?, ?, datetime('now', '+7 hours'), 'profile_slug_update', ?, datetime('now', '+7 hours'))
    `).bind(`slug_${crypto.randomUUID()}`, id, normalized.changes.slug, by).run()
  }
  return { ok: true, profile: await currentProfile(env, id) }
}

function manualSourceLinkId(platform, shop, itemId) {
  return `src_${platform}_${shop}_${itemId}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 220)
}

export async function linkWebsiteProductSource(env, rootId, input = {}, actor = {}) {
  await ensureWebsitePublicationTables(env)
  const id = cleanText(rootId)
  const selected = await resolveWebsiteSource(env, input)
  const platform = selected.provider_id
  const shop = selected.listing_shop_key
  const itemId = cleanText(input.platform_item_id || input.item_id)
  const expectedVersion = Number(input.expected_version ?? input.version)
  if (!id || !itemId) throw new Error('WEBSITE_SOURCE_REQUIRED')
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error('WEBSITE_PROFILE_VERSION_REQUIRED')
  const profile = await currentProfile(env, id)
  if (!profile) throw new Error('WEBSITE_PROFILE_NOT_FOUND')
  if (Number(profile.version || 0) !== expectedVersion) {
    return { ok: false, status: 409, error: 'WEBSITE_PROFILE_VERSION_CONFLICT', current_version: Number(profile.version || 0) }
  }
  const listing = await env.DB.prepare(`
    SELECT platform, shop, shop_id, platform_item_id, item_status, last_seen_at, updated_at
    FROM marketplace_product_knowledge
    WHERE LOWER(COALESCE(platform, '')) = ?
      AND LOWER(COALESCE(shop, '')) = LOWER(?)
      AND platform_item_id = ?
    LIMIT 1
  `).bind(platform, shop, itemId).first()
  if (!listing) throw new Error('WEBSITE_SOURCE_NOT_FOUND')
  const existing = await env.DB.prepare(`
    SELECT source_link_id, root_id, relationship_status
    FROM website_product_source_links
    WHERE platform = ? AND shop = ? AND platform_item_id = ?
    LIMIT 1
  `).bind(platform, shop, itemId).first()
  if (existing?.root_id && existing.root_id !== id && existing.relationship_status === 'linked') {
    throw new Error('WEBSITE_SOURCE_ALREADY_LINKED')
  }

  const by = actorId(actor)
  const sourceId = existing?.source_link_id || manualSourceLinkId(platform, shop, itemId)
  const results = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO website_product_source_links
        (source_link_id, root_id, platform, shop, shop_id, platform_item_id,
         relationship_status, source_listing_status, link_type,
         candidate_root_ids_json, matched_skus_json, last_seen_at,
         created_by, updated_by, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, 'linked', ?, 'manual', '[]', '[]', ?, ?, ?,
             datetime('now', '+7 hours'), datetime('now', '+7 hours')
      FROM website_product_profiles
      WHERE root_id = ? AND version = ?
      ON CONFLICT(platform, shop, platform_item_id) DO UPDATE SET
        root_id = excluded.root_id,
        relationship_status = 'linked',
        source_listing_status = excluded.source_listing_status,
        link_type = 'manual',
        last_seen_at = excluded.last_seen_at,
        updated_by = excluded.updated_by,
        updated_at = datetime('now', '+7 hours')
    `).bind(
      sourceId,
      id,
      platform,
      shop,
      cleanText(listing.shop_id),
      itemId,
      cleanText(listing.item_status || 'NORMAL').toUpperCase(),
      cleanText(listing.last_seen_at || listing.updated_at),
      by,
      by,
      id,
      expectedVersion
    ),
    env.DB.prepare(`
      UPDATE website_product_profiles
      SET primary_source_link_id = ?, version = version + 1,
          updated_by = ?, updated_at = datetime('now', '+7 hours')
      WHERE root_id = ? AND version = ?
    `).bind(sourceId, by, id, expectedVersion)
  ])
  if (!changeCount(results?.[1])) {
    const current = await currentProfile(env, id)
    return { ok: false, status: 409, error: 'WEBSITE_PROFILE_VERSION_CONFLICT', current_version: Number(current?.version || 0) }
  }
  return { ok: true, profile: await currentProfile(env, id), source_link_id: sourceId }
}