const DRAFT_PREFIX = 'product-content-drafts/v1'
const MAX_IMAGES = 9
const MAX_TITLE_LENGTH = 255
const MAX_DESCRIPTION_LENGTH = 30000
const ALLOWED_PLATFORMS = new Set(['shopee', 'tiktok', 'lazada'])

function text(value) {
  return String(value ?? '').trim()
}

function lower(value) {
  return text(value).toLowerCase()
}

function unique(values = []) {
  return [...new Set(values)]
}

function parseArray(value) {
  if (Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(String(value || '[]'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function isHttpUrl(value) {
  try {
    const url = new URL(text(value))
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function safeSegment(value) {
  return encodeURIComponent(text(value).slice(0, 500))
}

export function normalizeMarketplaceContentIdentity(input = {}) {
  const platform = lower(input.platform)
  const shop = text(input.shop)
  const shopId = text(input.shop_id || input.shopId)
  const platformItemId = text(input.platform_item_id || input.platformItemId || input.item_id || input.itemId)
  if (!ALLOWED_PLATFORMS.has(platform)) return { ok: false, error: 'Sàn chưa được hỗ trợ.' }
  if (!shop && !shopId) return { ok: false, error: 'Chưa xác định shop.' }
  if (!platformItemId) return { ok: false, error: 'Chưa xác định sản phẩm.' }
  return { ok: true, value: { platform, shop, shop_id: shopId, platform_item_id: platformItemId } }
}

export function buildMarketplaceContentDraftKey(input = {}) {
  const identity = normalizeMarketplaceContentIdentity(input)
  if (!identity.ok) return ''
  const value = identity.value
  return `${DRAFT_PREFIX}/content/${safeSegment(value.platform)}/${safeSegment(value.shop || value.shop_id)}/${safeSegment(value.platform_item_id)}.json`
}

export function buildMarketplaceContentDraftAssetKey(input = {}) {
  const identity = normalizeMarketplaceContentIdentity(input)
  if (!identity.ok) return ''
  const value = identity.value
  const extension = text(input.extension || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'jpg'
  const suffix = text(input.suffix || crypto.randomUUID()).replace(/[^a-z0-9-]/gi, '').slice(0, 80) || crypto.randomUUID()
  return `${DRAFT_PREFIX}/assets/${safeSegment(value.platform)}/${safeSegment(value.shop || value.shop_id)}/${safeSegment(value.platform_item_id)}/${suffix}.${extension}`
}

export function normalizeMarketplaceContentDraft(input = {}) {
  const identity = normalizeMarketplaceContentIdentity(input)
  if (!identity.ok) return identity
  const title = text(input.title)
  const description = String(input.description ?? '').replace(/\r/g, '').trim()
  const images = unique((Array.isArray(input.images) ? input.images : []).map(text).filter(isHttpUrl)).slice(0, MAX_IMAGES)
  if (!title) return { ok: false, error: 'Tên sản phẩm không được để trống.' }
  if (title.length > MAX_TITLE_LENGTH) return { ok: false, error: `Tên sản phẩm tối đa ${MAX_TITLE_LENGTH} ký tự.` }
  if (description.length > MAX_DESCRIPTION_LENGTH) return { ok: false, error: 'Mô tả sản phẩm quá dài.' }
  if ((Array.isArray(input.images) ? input.images.length : 0) > MAX_IMAGES) return { ok: false, error: `Tối đa ${MAX_IMAGES} ảnh cho một sản phẩm.` }
  if ((Array.isArray(input.images) ? input.images : []).some(value => text(value) && !isHttpUrl(value))) return { ok: false, error: 'Có ảnh không hợp lệ.' }
  return { ok: true, value: { ...identity.value, title, description, images } }
}

export function mergeMarketplaceContentDraft(source = {}, draft = null) {
  const base = {
    title: text(source.title || source.product_name),
    description: String(source.description ?? '').replace(/\r/g, '').trim(),
    images: unique(parseArray(source.images).map(text).filter(isHttpUrl)).slice(0, MAX_IMAGES)
  }
  if (!draft || typeof draft !== 'object') return base
  return {
    title: Object.prototype.hasOwnProperty.call(draft, 'title') ? text(draft.title) : base.title,
    description: Object.prototype.hasOwnProperty.call(draft, 'description') ? String(draft.description ?? '').replace(/\r/g, '').trim() : base.description,
    images: Object.prototype.hasOwnProperty.call(draft, 'images') ? unique(parseArray(draft.images).map(text).filter(isHttpUrl)).slice(0, MAX_IMAGES) : base.images
  }
}

export function extractMarketplaceContentDraftAssetKey(value, origin = '') {
  try {
    const url = new URL(text(value), origin || 'https://local.invalid')
    const key = text(url.searchParams.get('key'))
    return key.startsWith(`${DRAFT_PREFIX}/assets/`) ? key : ''
  } catch {
    return ''
  }
}

export async function readMarketplaceContentDraft(env, input = {}) {
  const key = buildMarketplaceContentDraftKey(input)
  if (!key || !env?.STORAGE?.get) return null
  const object = await env.STORAGE.get(key)
  if (!object) return null
  try {
    const parsed = JSON.parse(await object.text())
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

async function readKnowledgeSource(env, identity) {
  try {
    return await env.DB.prepare(`
      SELECT product_name, description, images, source, updated_at
      FROM marketplace_product_knowledge
      WHERE LOWER(COALESCE(platform, '')) = ?
        AND COALESCE(platform_item_id, '') = ?
        AND ((? <> '' AND LOWER(COALESCE(shop, '')) = LOWER(?)) OR (? <> '' AND COALESCE(shop_id, '') = ?))
      ORDER BY datetime(COALESCE(NULLIF(updated_at, ''), created_at)) DESC, id DESC
      LIMIT 1
    `).bind(identity.platform, identity.platform_item_id, identity.shop, identity.shop, identity.shop_id, identity.shop_id).first()
  } catch {
    return null
  }
}

async function readVariationSource(env, identity) {
  try {
    return await env.DB.prepare(`
      SELECT product_name, image_url, updated_at
      FROM product_variations
      WHERE LOWER(COALESCE(platform, '')) = ?
        AND COALESCE(platform_item_id, '') = ?
        AND (? <> '' AND LOWER(COALESCE(shop, '')) = LOWER(?))
      ORDER BY datetime(COALESCE(updated_at, '')) DESC, id DESC
      LIMIT 1
    `).bind(identity.platform, identity.platform_item_id, identity.shop, identity.shop).first()
  } catch {
    return null
  }
}

export async function getMarketplaceContentDraft(env, input = {}) {
  const identity = normalizeMarketplaceContentIdentity(input)
  if (!identity.ok) return identity
  const [knowledge, variation, draft] = await Promise.all([
    readKnowledgeSource(env, identity.value),
    readVariationSource(env, identity.value),
    readMarketplaceContentDraft(env, identity.value)
  ])
  const source = knowledge
    ? {
        title: text(knowledge.product_name),
        description: String(knowledge.description ?? ''),
        images: parseArray(knowledge.images),
        source_label: 'Dữ liệu đồng bộ từ sàn',
        updated_at: text(knowledge.updated_at)
      }
    : variation
      ? {
          title: text(variation.product_name),
          description: '',
          images: text(variation.image_url) ? [text(variation.image_url)] : [],
          source_label: 'Dữ liệu sản phẩm đã đồng bộ',
          updated_at: text(variation.updated_at)
        }
      : null
  if (!source) return { ok: false, status: 404, error: 'Chưa có nội dung sản phẩm để chỉnh sửa. Hãy đồng bộ sản phẩm trước.' }
  return {
    ok: true,
    value: {
      ...identity.value,
      source,
      content: mergeMarketplaceContentDraft(source, draft),
      has_draft: Boolean(draft),
      draft_updated_at: text(draft?.updated_at)
    }
  }
}

export async function saveMarketplaceContentDraft(env, input = {}) {
  const normalized = normalizeMarketplaceContentDraft(input)
  if (!normalized.ok) return normalized
  if (!env?.STORAGE?.put) return { ok: false, error: 'Kho lưu nháp chưa sẵn sàng.' }
  const updatedAt = new Date().toISOString()
  const key = buildMarketplaceContentDraftKey(normalized.value)
  const record = {
    version: 1,
    ...normalized.value,
    updated_at: updatedAt,
    save_mode: 'internal_draft'
  }
  await env.STORAGE.put(key, JSON.stringify(record), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' }
  })
  return { ok: true, value: record }
}

export const marketplaceContentDraftLimits = {
  max_images: MAX_IMAGES,
  max_title_length: MAX_TITLE_LENGTH,
  max_description_length: MAX_DESCRIPTION_LENGTH
}
