const EVIDENCE_PREFIX = 'evidence/'
const PACKING_VIDEO_PREFIX = `${EVIDENCE_PREFIX}packing_videos/`
const LEGACY_PACKING_VIDEO_PREFIX = 'packing_videos/'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function safeSegment(value, fallback = 'unknown') {
  const cleaned = cleanText(value)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
  return cleaned || fallback
}

function safeVideoExtension(value) {
  const extension = cleanText(value).toLowerCase().replace(/^\./, '')
  if (!['mp4', 'webm'].includes(extension)) throw new Error('invalid_video_extension')
  return extension
}

export function isEvidenceStorageKey(key) {
  return cleanText(key).startsWith(EVIDENCE_PREFIX)
}

export function isPackingVideoStorageKey(key) {
  const storageKey = cleanText(key)
  return storageKey.startsWith(PACKING_VIDEO_PREFIX) ||
    storageKey.startsWith(LEGACY_PACKING_VIDEO_PREFIX)
}

export function buildPackingVideoKey(orderId, timestamp, extension) {
  const safeOrderId = safeSegment(orderId, 'unknown-order')
  const safeTimestamp = safeSegment(timestamp, String(Date.now()))
  return `${PACKING_VIDEO_PREFIX}${safeOrderId}_${safeTimestamp}.${safeVideoExtension(extension)}`
}

function buildLegacyPackingVideoKey(orderId, timestamp, extension) {
  const safeOrderId = safeSegment(orderId, 'unknown-order')
  const safeTimestamp = safeSegment(timestamp, String(Date.now()))
  return `${LEGACY_PACKING_VIDEO_PREFIX}${safeOrderId}_${safeTimestamp}.${safeVideoExtension(extension)}`
}

export function resolveEvidenceStorage(env) {
  if (env?.EVIDENCE_R2) {
    return { bucket: env.EVIDENCE_R2, binding: 'EVIDENCE_R2' }
  }
  return { bucket: env?.STORAGE || null, binding: env?.STORAGE ? 'STORAGE' : '' }
}

export async function putPackingVideoObject(env, input = {}) {
  const storage = resolveEvidenceStorage(env)
  if (!storage.bucket?.put) throw new Error('evidence_storage_unavailable')
  const key = storage.binding === 'EVIDENCE_R2'
    ? buildPackingVideoKey(input.order_id, input.timestamp, input.extension)
    : buildLegacyPackingVideoKey(input.order_id, input.timestamp, input.extension)
  await storage.bucket.put(key, input.body, {
    httpMetadata: {
      contentType: cleanText(input.content_type) || 'application/octet-stream'
    }
  })
  return { key, storage_binding: storage.binding }
}

export async function getStoredFileObject(env, key) {
  const storageKey = cleanText(key)
  if (!storageKey) return { object: null, storage_binding: '' }
  if (isEvidenceStorageKey(storageKey) && env?.EVIDENCE_R2?.get) {
    const object = await env.EVIDENCE_R2.get(storageKey)
    if (object) return { object, storage_binding: 'EVIDENCE_R2' }
  }
  if (env?.STORAGE?.get) {
    const object = await env.STORAGE.get(storageKey)
    if (object) return { object, storage_binding: 'STORAGE' }
  }
  return { object: null, storage_binding: '' }
}

export async function deleteStoredFileObject(env, key) {
  const storageKey = cleanText(key)
  if (!storageKey) return { deleted: false, storage_binding: '' }
  if (isEvidenceStorageKey(storageKey) && env?.EVIDENCE_R2?.delete) {
    await env.EVIDENCE_R2.delete(storageKey)
    return { deleted: true, storage_binding: 'EVIDENCE_R2' }
  }
  if (env?.STORAGE?.delete) {
    await env.STORAGE.delete(storageKey)
    return { deleted: true, storage_binding: 'STORAGE' }
  }
  return { deleted: false, storage_binding: '' }
}
