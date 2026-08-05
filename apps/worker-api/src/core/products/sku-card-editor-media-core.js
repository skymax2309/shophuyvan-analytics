const MEDIA_PREFIX = 'product-master/v1/media/'
const MAX_BYTES = 5 * 1024 * 1024
const MAX_FILES = 8
const ALLOWED_MEDIA = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp']
])

export class SkuCardEditorMediaError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

function text(value, limit = 500) {
  return String(value ?? '').trim().slice(0, limit)
}

function extensionFromName(name) {
  const match = text(name, 240).toLowerCase().match(/\.([a-z0-9]+)$/)
  return match?.[1] || ''
}

function safeSegment(value) {
  return text(value, 160).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'product'
}

export function validateSkuCardEditorMedia(file = {}) {
  const extension = extensionFromName(file.name)
  const contentType = text(file.type, 80).toLowerCase()
  const expectedType = ALLOWED_MEDIA.get(extension)
  if (!expectedType || !['image/jpeg', 'image/png', 'image/webp'].includes(contentType) || contentType !== expectedType) {
    throw new SkuCardEditorMediaError('INVALID_IMAGE_TYPE', 'Chỉ nhận ảnh JPEG, PNG hoặc WebP.')
  }
  const size = Number(file.size)
  if (!Number.isFinite(size) || size <= 0) throw new SkuCardEditorMediaError('INVALID_IMAGE', 'Tệp ảnh không hợp lệ.')
  if (size > MAX_BYTES) throw new SkuCardEditorMediaError('IMAGE_TOO_LARGE', 'Mỗi ảnh tối đa 5MB.')
  return { extension, contentType }
}

export function isSkuCardEditorMediaKey(key) {
  return text(key, 500).startsWith(MEDIA_PREFIX)
}

export async function uploadSkuCardEditorMedia(env, input = {}) {
  if (!env?.STORAGE?.put) throw new SkuCardEditorMediaError('MEDIA_STORAGE_UNAVAILABLE', 'Kho ảnh sản phẩm chưa sẵn sàng.', 503)
  const files = Array.isArray(input.files) ? input.files : []
  if (!files.length) throw new SkuCardEditorMediaError('IMAGE_REQUIRED', 'Hãy chọn ít nhất một ảnh từ máy tính.')
  if (files.length > MAX_FILES) throw new SkuCardEditorMediaError('TOO_MANY_IMAGES', 'Mỗi lần chỉ tải tối đa 8 ảnh.')
  const productKey = safeSegment(input.sku)
  const uploaded = []
  for (const file of files) {
    const { extension, contentType } = validateSkuCardEditorMedia(file)
    const key = `${MEDIA_PREFIX}${productKey}/${Date.now()}-${crypto.randomUUID()}.${extension}`
    await env.STORAGE.put(key, file.stream(), {
      httpMetadata: { contentType, cacheControl: 'private, max-age=31536000, immutable' },
      customMetadata: { source: 'product_card_editor', original_name: text(file.name, 240) }
    })
    uploaded.push({ key, url: `/api/products/card-editor/media?key=${encodeURIComponent(key)}` })
  }
  return uploaded
}

export async function readSkuCardEditorMedia(env, key) {
  const safeKey = text(key, 500)
  if (!isSkuCardEditorMediaKey(safeKey)) throw new SkuCardEditorMediaError('MEDIA_NOT_FOUND', 'Không tìm thấy ảnh sản phẩm.', 404)
  const object = await env?.STORAGE?.get?.(safeKey)
  if (!object) throw new SkuCardEditorMediaError('MEDIA_NOT_FOUND', 'Không tìm thấy ảnh sản phẩm.', 404)
  return object
}

export async function deleteSkuCardEditorMedia(env, key) {
  const safeKey = text(key, 500)
  if (!isSkuCardEditorMediaKey(safeKey)) throw new SkuCardEditorMediaError('MEDIA_NOT_FOUND', 'Không tìm thấy ảnh sản phẩm.', 404)
  if (!env?.STORAGE?.delete) throw new SkuCardEditorMediaError('MEDIA_STORAGE_UNAVAILABLE', 'Kho ảnh sản phẩm chưa sẵn sàng.', 503)
  await env.STORAGE.delete(safeKey)
}

