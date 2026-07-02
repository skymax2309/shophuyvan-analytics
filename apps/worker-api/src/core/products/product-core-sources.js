import { recordProductEvent } from './product-core-event-core.js'
import { getKnowledgeById } from './product-core-workflow.js'

const MAX_SOURCE_FILE_BYTES = 10 * 1024 * 1024
const SOURCE_TYPES = new Set([
  'original_wiring_image',
  'original_installation_image',
  'ai_reference_diagram',
  'source_document'
])
const SOURCE_STATUSES = new Set(['pending_review', 'approved', 'active', 'rejected'])
const SOURCE_FILE_TYPES = new Map([
  ['image/jpeg', new Set(['jpg', 'jpeg'])],
  ['image/png', new Set(['png'])],
  ['image/webp', new Set(['webp'])],
  ['application/pdf', new Set(['pdf'])]
])

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function jsonText(value, fallback = {}) {
  try {
    return stableJson(value ?? fallback)
  } catch {
    return stableJson(fallback)
  }
}

async function hashText(value) {
  const bytes = new TextEncoder().encode(String(value || ''))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function hashBytes(value) {
  const hash = await crypto.subtle.digest('SHA-256', value)
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function fileExtension(name) {
  const match = cleanText(name, 500).toLowerCase().match(/\.([a-z0-9]+)$/)
  return match?.[1] || ''
}

function hasExpectedFileSignature(contentType, arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer)
  if (contentType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (contentType === 'image/png') {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    return bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte)
  }
  if (contentType === 'image/webp') {
    return bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  }
  if (contentType === 'application/pdf') {
    return bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === '%PDF-'
  }
  return false
}

function safeFileStem(name) {
  const extension = fileExtension(name)
  const withoutExtension = extension ? cleanText(name, 500).slice(0, -(extension.length + 1)) : cleanText(name, 500)
  return withoutExtension
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'source'
}

function validatedSourceType(value) {
  const sourceType = cleanText(value || 'original_wiring_image', 80)
  return SOURCE_TYPES.has(sourceType) ? sourceType : ''
}

function validatedSourceStatus(value) {
  const sourceStatus = cleanText(value || 'pending_review', 40)
  return SOURCE_STATUSES.has(sourceStatus) ? sourceStatus : ''
}

async function recordSourceEvent(env, knowledge, source, actor, eventType, payload = {}) {
  return recordProductEvent(env, {
    product_key: knowledge.product_key,
    sku: knowledge.sku,
    entity_type: 'product_knowledge_source',
    entity_id: String(source?.id || ''),
    event_type: eventType,
    actor_type: actor.type,
    actor_id: actor.id,
    source: 'product_core',
    payload: {
      knowledge_id: knowledge.id,
      source_id: source?.id || null,
      source_type: source?.source_type || '',
      source_status: source?.source_status || '',
      source_file_key: source?.source_file_key || '',
      ...payload
    }
  })
}

async function ensureSourceSchema(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS product_knowledge_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_knowledge_id INTEGER,
      product_key TEXT NOT NULL,
      sku TEXT DEFAULT '',
      source_type TEXT NOT NULL,
      source_title TEXT DEFAULT '',
      source_uri TEXT DEFAULT '',
      source_file_key TEXT DEFAULT '',
      source_hash TEXT DEFAULT '',
      source_status TEXT NOT NULL DEFAULT 'active',
      captured_at TEXT DEFAULT '',
      extracted_text TEXT DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      notes TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_product_knowledge_sources_knowledge ON product_knowledge_sources(product_knowledge_id, source_type)').run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_product_knowledge_sources_product ON product_knowledge_sources(product_key, source_type, source_status, updated_at)').run()
}

function sourceRow(row = {}) {
  return {
    ...row,
    metadata: parseJson(row.metadata_json, {})
  }
}

export async function listProductKnowledgeSources(env, knowledgeId) {
  await ensureSourceSchema(env)
  const knowledge = await getKnowledgeById(env, knowledgeId)
  if (!knowledge) return { ok: false, status: 404, error: 'knowledge_not_found' }
  const { results } = await env.DB.prepare(`
    SELECT *
    FROM product_knowledge_sources
    WHERE product_knowledge_id = ?
    ORDER BY CASE source_status WHEN 'approved' THEN 0 WHEN 'pending_review' THEN 1 ELSE 2 END,
             datetime(COALESCE(NULLIF(updated_at, ''), created_at)) DESC,
             id DESC
  `).bind(knowledgeId).all()
  return { ok: true, knowledge_id: knowledgeId, sources: (results || []).map(sourceRow) }
}

export async function updateProductKnowledgeSourceStatus(env, knowledgeId, sourceId, input = {}, actor = {}) {
  await ensureSourceSchema(env)
  const knowledge = await getKnowledgeById(env, knowledgeId)
  if (!knowledge) return { ok: false, status: 404, error: 'knowledge_not_found' }
  const nextStatus = cleanText(input.source_status || input.status, 40)
  if (!new Set(['approved', 'rejected']).has(nextStatus)) {
    return { ok: false, status: 400, error: 'source_review_status_invalid' }
  }
  const current = await env.DB.prepare(`
    SELECT *
    FROM product_knowledge_sources
    WHERE id = ? AND product_knowledge_id = ?
    LIMIT 1
  `).bind(sourceId, knowledgeId).first()
  if (!current) return { ok: false, status: 404, error: 'knowledge_source_not_found' }
  if (current.source_status === nextStatus) {
    return { ok: true, action: 'idempotent', source: sourceRow(current) }
  }
  if (!new Set(['pending_review', 'active']).has(current.source_status)) {
    return {
      ok: false,
      status: 409,
      error: 'source_review_state_conflict',
      details: { current_status: current.source_status, requested_status: nextStatus }
    }
  }
  await env.DB.prepare(`
    UPDATE product_knowledge_sources
    SET source_status = ?, updated_at = datetime('now', '+7 hours')
    WHERE id = ? AND product_knowledge_id = ?
  `).bind(nextStatus, sourceId, knowledgeId).run()
  const source = sourceRow(await env.DB.prepare('SELECT * FROM product_knowledge_sources WHERE id = ?').bind(sourceId).first())
  await recordSourceEvent(
    env,
    knowledge,
    source,
    actor,
    nextStatus === 'approved' ? 'knowledge_source_approved' : 'knowledge_source_rejected',
    { previous_status: current.source_status }
  )
  return { ok: true, action: nextStatus, source }
}

export async function saveProductKnowledgeSource(env, knowledgeId, input = {}, actor = {}, options = {}) {
  await ensureSourceSchema(env)
  const knowledge = await getKnowledgeById(env, knowledgeId)
  if (!knowledge) return { ok: false, status: 404, error: 'knowledge_not_found' }
  const uri = cleanText(input.source_uri || input.uri || input.url || input.file_url, 1000)
  const fileKey = cleanText(input.source_file_key || input.file_key || input.r2_key, 1000)
  if (!uri && !fileKey) return { ok: false, status: 400, error: 'source_uri_or_file_key_required' }
  const sourceType = validatedSourceType(input.source_type || input.type)
  if (!sourceType) return { ok: false, status: 400, error: 'source_type_invalid' }
  const sourceStatus = validatedSourceStatus(input.source_status || input.status)
  if (!sourceStatus) return { ok: false, status: 400, error: 'source_status_invalid' }
  const extractedText = cleanText(input.extracted_text || input.ocr_text, 30000)
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {}
  const sourceHash = cleanText(input.source_hash || input.hash, 160) || await hashText(jsonText({ knowledgeId, sourceType, uri, fileKey, extractedText }))
  const existing = await env.DB.prepare(`
    SELECT id
    FROM product_knowledge_sources
    WHERE product_knowledge_id = ? AND source_type = ? AND source_hash = ?
    LIMIT 1
  `).bind(knowledgeId, sourceType, sourceHash).first()
  if (existing?.id) {
    await env.DB.prepare(`
      UPDATE product_knowledge_sources
      SET source_title = ?, source_uri = ?, source_file_key = ?, source_status = ?,
          captured_at = ?, extracted_text = ?, metadata_json = ?, notes = ?,
          updated_at = datetime('now', '+7 hours')
      WHERE id = ?
    `).bind(
      cleanText(input.source_title || input.title, 500),
      uri,
      fileKey,
      sourceStatus,
      cleanText(input.captured_at, 80),
      extractedText,
      jsonText(metadata),
      cleanText(input.notes || input.note, 2000),
      existing.id
    ).run()
    const source = sourceRow(await env.DB.prepare('SELECT * FROM product_knowledge_sources WHERE id = ?').bind(existing.id).first())
    await recordSourceEvent(env, knowledge, source, actor, options.eventType || 'knowledge_source_updated')
    return { ok: true, action: 'updated', source }
  }
  const result = await env.DB.prepare(`
    INSERT INTO product_knowledge_sources
      (product_knowledge_id, product_key, sku, source_type, source_title, source_uri,
       source_file_key, source_hash, source_status, captured_at, extracted_text,
       metadata_json, notes, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    knowledgeId,
    knowledge.product_key,
    knowledge.sku,
    sourceType,
    cleanText(input.source_title || input.title, 500),
    uri,
    fileKey,
    sourceHash,
    sourceStatus,
    cleanText(input.captured_at, 80),
    extractedText,
    jsonText(metadata),
    cleanText(input.notes || input.note, 2000),
    cleanText(actor.id || input.created_by, 160)
  ).run()
  const id = result?.meta?.last_row_id
  const source = sourceRow(await env.DB.prepare('SELECT * FROM product_knowledge_sources WHERE id = ?').bind(id).first())
  await recordSourceEvent(env, knowledge, source, actor, options.eventType || 'knowledge_source_created')
  return { ok: true, action: 'inserted', source }
}

export async function uploadProductKnowledgeSource(env, knowledgeId, formData, actor = {}, origin = '') {
  await ensureSourceSchema(env)
  const knowledge = await getKnowledgeById(env, knowledgeId)
  if (!knowledge) return { ok: false, status: 404, error: 'knowledge_not_found' }
  if (!env.STORAGE) return { ok: false, status: 503, error: 'source_storage_unavailable' }

  const file = formData?.get?.('file')
  if (!file || typeof file.arrayBuffer !== 'function') {
    return { ok: false, status: 400, error: 'source_file_required' }
  }
  if (!file.size || file.size > MAX_SOURCE_FILE_BYTES) {
    return { ok: false, status: 413, error: 'source_file_too_large' }
  }

  const contentType = cleanText(file.type, 120).toLowerCase()
  const extension = fileExtension(file.name)
  const allowedExtensions = SOURCE_FILE_TYPES.get(contentType)
  if (!allowedExtensions || !allowedExtensions.has(extension)) {
    return { ok: false, status: 415, error: 'source_file_type_invalid' }
  }

  const sourceType = validatedSourceType(formData.get('source_type'))
  if (!sourceType) return { ok: false, status: 400, error: 'source_type_invalid' }

  const bytes = await file.arrayBuffer()
  if (!bytes.byteLength || bytes.byteLength > MAX_SOURCE_FILE_BYTES) {
    return { ok: false, status: 413, error: 'source_file_too_large' }
  }
  if (!hasExpectedFileSignature(contentType, bytes)) {
    return { ok: false, status: 415, error: 'source_file_type_invalid' }
  }

  const fileHash = await hashBytes(bytes)
  const storageKey = `product-knowledge/${knowledgeId}/${fileHash.slice(0, 24)}-${safeFileStem(file.name)}.${extension}`
  const existingObject = await env.STORAGE.head(storageKey)
  await env.STORAGE.put(storageKey, bytes, {
    httpMetadata: { contentType },
    customMetadata: {
      knowledge_id: String(knowledgeId),
      source_type: sourceType,
      file_hash: fileHash
    }
  })

  const publicOrigin = cleanText(origin, 500).replace(/\/+$/, '')
  const sourceUri = publicOrigin ? `${publicOrigin}/api/file/${encodeURIComponent(storageKey)}` : ''
  try {
    const result = await saveProductKnowledgeSource(env, knowledgeId, {
      source_type: sourceType,
      source_status: 'pending_review',
      source_title: cleanText(formData.get('source_title') || file.name, 500),
      source_uri: sourceUri,
      source_file_key: storageKey,
      source_hash: fileHash,
      extracted_text: cleanText(formData.get('extracted_text'), 30000),
      notes: cleanText(formData.get('notes'), 2000),
      metadata: {
        content_type: contentType,
        original_file_name: cleanText(file.name, 500),
        size_bytes: bytes.byteLength,
        storage: 'r2',
        upload_source: 'product_knowledge_editor'
      }
    }, actor, { eventType: 'knowledge_source_uploaded' })

    if (result?.ok === false && !existingObject) {
      await env.STORAGE.delete(storageKey).catch(() => null)
    }
    return result
  } catch (error) {
    if (!existingObject) {
      const savedSource = await env.DB.prepare(`
        SELECT id
        FROM product_knowledge_sources
        WHERE product_knowledge_id = ? AND source_type = ? AND source_hash = ?
        LIMIT 1
      `).bind(knowledgeId, sourceType, fileHash).first().catch(() => null)
      if (!savedSource?.id) await env.STORAGE.delete(storageKey).catch(() => null)
    }
    throw error
  }
}
