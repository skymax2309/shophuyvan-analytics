import {
  buildMarketplaceContentDraftAssetKey,
  extractMarketplaceContentDraftAssetKey,
  getMarketplaceContentDraft,
  marketplaceContentDraftLimits,
  normalizeMarketplaceContentDraft,
  normalizeMarketplaceContentIdentity,
  readMarketplaceContentDraft,
  saveMarketplaceContentDraft
} from '../../core/products/marketplace-content-draft-core.js'

const IMAGE_TYPES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp']
])
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

function text(value) {
  return String(value ?? '').trim()
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(String(value || ''))
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

function response(data, cors, status = 200) {
  return Response.json(data, { status, headers: cors })
}

function imageAssetUrl(request, storageKey) {
  return `${new URL(request.url).origin}/api/products/marketplace-content/image?key=${encodeURIComponent(storageKey)}`
}

function validImageFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') return 'Không tìm thấy ảnh đã chọn.'
  if (!IMAGE_TYPES.has(file.type)) return 'Chỉ nhận ảnh JPEG, PNG hoặc WEBP.'
  if (Number(file.size || 0) > MAX_IMAGE_BYTES) return 'Mỗi ảnh tối đa 5 MB.'
  return ''
}

function normalizeManifest(value, files = []) {
  const entries = Array.isArray(value) ? value : []
  if (entries.length > marketplaceContentDraftLimits.max_images) return { ok: false, error: `Tối đa ${marketplaceContentDraftLimits.max_images} ảnh cho một sản phẩm.` }
  const usedFiles = new Set()
  const normalized = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'Danh sách ảnh không hợp lệ.' }
    if (entry.kind === 'url') {
      const url = text(entry.url)
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'Có ảnh không hợp lệ.' }
      normalized.push({ kind: 'url', url })
      continue
    }
    if (entry.kind === 'file') {
      const index = Number(entry.index)
      if (!Number.isInteger(index) || index < 0 || index >= files.length || usedFiles.has(index)) return { ok: false, error: 'Có ảnh mới không hợp lệ.' }
      const error = validImageFile(files[index])
      if (error) return { ok: false, error }
      usedFiles.add(index)
      normalized.push({ kind: 'file', index })
      continue
    }
    return { ok: false, error: 'Có ảnh không hợp lệ.' }
  }
  return { ok: true, value: normalized }
}

async function storeDraftImage(env, identity, file) {
  const extension = IMAGE_TYPES.get(file.type) || 'jpg'
  const storageKey = buildMarketplaceContentDraftAssetKey({ ...identity, extension })
  await env.STORAGE.put(storageKey, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type }
  })
  return storageKey
}

async function loadDraftAssetKeys(env, identity, request) {
  const existing = await readMarketplaceContentDraft(env, identity)
  return new Set((existing?.images || [])
    .map(value => extractMarketplaceContentDraftAssetKey(value, new URL(request.url).origin))
    .filter(Boolean))
}

async function saveDraft(request, env, cors) {
  const form = await request.formData().catch(() => null)
  if (!form) return response({ error: 'Không đọc được dữ liệu cần lưu.' }, cors, 400)
  const identity = normalizeMarketplaceContentIdentity({
    platform: form.get('platform'),
    shop: form.get('shop'),
    shop_id: form.get('shop_id'),
    platform_item_id: form.get('platform_item_id')
  })
  if (!identity.ok) return response({ error: identity.error }, cors, 400)
  const loaded = await getMarketplaceContentDraft(env, identity.value)
  if (!loaded.ok) return response({ error: loaded.error }, cors, loaded.status || 400)
  const files = form.getAll('new_image').filter(file => file && typeof file.arrayBuffer === 'function')
  const manifest = normalizeManifest(parseJson(form.get('images_manifest'), []), files)
  if (!manifest.ok) return response({ error: manifest.error }, cors, 400)

  const previousAssetKeys = await loadDraftAssetKeys(env, identity.value, request)
  const addedAssetKeys = []
  try {
    const images = []
    for (const item of manifest.value) {
      if (item.kind === 'url') {
        images.push(item.url)
      } else {
        const key = await storeDraftImage(env, identity.value, files[item.index])
        addedAssetKeys.push(key)
        images.push(imageAssetUrl(request, key))
      }
    }
    const normalized = normalizeMarketplaceContentDraft({
      ...identity.value,
      title: form.get('title'),
      description: form.get('description'),
      images
    })
    if (!normalized.ok) return response({ error: normalized.error }, cors, 400)
    const saved = await saveMarketplaceContentDraft(env, normalized.value)
    if (!saved.ok) return response({ error: saved.error }, cors, 400)
    const nextAssetKeys = new Set(images.map(value => extractMarketplaceContentDraftAssetKey(value, new URL(request.url).origin)).filter(Boolean))
    const removedAssetKeys = [...previousAssetKeys].filter(key => !nextAssetKeys.has(key))
    if (removedAssetKeys.length) await env.STORAGE.delete(removedAssetKeys).catch(() => null)
    return response({
      status: 'ok',
      content: {
        ...loaded.value,
        content: normalized.value,
        has_draft: true,
        draft_updated_at: saved.value.updated_at
      }
    }, cors)
  } catch {
    if (addedAssetKeys.length) await env.STORAGE.delete(addedAssetKeys).catch(() => null)
    return response({ error: 'Không thể lưu nháp nội bộ. Vui lòng thử lại.' }, cors, 500)
  }
}

async function serveDraftImage(request, env, cors) {
  const url = new URL(request.url)
  const key = text(url.searchParams.get('key'))
  if (!key.startsWith('product-content-drafts/v1/assets/')) return response({ error: 'Ảnh không hợp lệ.' }, cors, 400)
  const object = await env.STORAGE.get(key)
  if (!object) return response({ error: 'Ảnh không còn tồn tại.' }, cors, 404)
  const headers = new Headers(cors)
  headers.set('Content-Type', object.httpMetadata?.contentType || 'application/octet-stream')
  headers.set('Cache-Control', 'private, max-age=300')
  if (object.httpEtag) headers.set('ETag', object.httpEtag)
  return new Response(object.body, { headers })
}

export async function handleMarketplaceContentDraftRoutes(request, env, cors) {
  const url = new URL(request.url)
  if (url.pathname === '/api/products/marketplace-content' && request.method === 'GET') {
    const loaded = await getMarketplaceContentDraft(env, {
      platform: url.searchParams.get('platform'),
      shop: url.searchParams.get('shop'),
      shop_id: url.searchParams.get('shop_id'),
      platform_item_id: url.searchParams.get('platform_item_id')
    })
    return loaded.ok ? response({ status: 'ok', content: loaded.value }, cors) : response({ error: loaded.error }, cors, loaded.status || 400)
  }
  if (url.pathname === '/api/products/marketplace-content/draft' && request.method === 'POST') return saveDraft(request, env, cors)
  if (url.pathname === '/api/products/marketplace-content/image' && request.method === 'GET') return serveDraftImage(request, env, cors)
  return null
}
