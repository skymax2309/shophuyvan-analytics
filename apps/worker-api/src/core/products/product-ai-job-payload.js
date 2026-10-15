import { normalizeDnaVersion } from './product-core-visual-dna-core.js'
import { resolveKnowledgeGrouping } from './product-knowledge-group-core.js'
import { DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST, discoverProductAiProviders } from './product-ai-provider-registry.js'

export const DEFAULT_PROVIDER_ORDER = Object.freeze(discoverProductAiProviders())
const PLACEHOLDER_TEXT_KEYS = new Set([
  'missing',
  'n a',
  'na',
  'none',
  'null',
  'undefined',
  'unknown',
  'not available',
  'no data',
  'tbd',
  'todo',
  'khong ro',
  'chua ro',
  'khong co',
  'thieu du lieu',
  'dang cap nhat'
])

export function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function placeholderTextKey(value, limit = 500) {
  const cleaned = cleanText(value, limit).toLowerCase()
  if (!cleaned) return ''
  return cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function parseJson(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export function jsonText(value, fallback = {}) {
  try {
    return JSON.stringify(value ?? fallback)
  } catch {
    return JSON.stringify(fallback)
  }
}

export function isoNow() {
  return new Date().toISOString()
}

export function jobId() {
  return `paij_${crypto.randomUUID().replaceAll('-', '')}`
}

export function leaseToken() {
  return crypto.randomUUID().replaceAll('-', '')
}

export function providerOrder(value, manifest = DEFAULT_PRODUCT_AI_PROVIDER_MANIFEST) {
  const allowed = discoverProductAiProviders(manifest)
  const providers = new Set(allowed)
  const raw = Array.isArray(value) ? value : []
  const result = []
  for (const item of raw) {
    const provider = cleanText(item, 40).toLowerCase()
    if (providers.has(provider) && !result.includes(provider)) result.push(provider)
  }
  return result.length ? result : allowed
}

export function buildProductAiJobSemanticIdempotencyKey(input = {}) {
  const sku = cleanText(input.sku, 160)
  const modelKey = cleanText(input.model_key || input.model, 160)
  const knowledgeType = cleanText(input.knowledge_type || input.type, 80).toLowerCase()
  const grouping = resolveKnowledgeGrouping(input)
  const dnaIdentity = cleanText(
    input.source_visual_dna_id ?? input.visual_dna_id ?? input.dna_id,
    80
  ) || normalizeDnaVersion(input.dna_version || input.source_dna_version) || 'no-dna'
  const triggerReason = cleanText(
    input.trigger_reason ||
      input.source_context?.trigger_reason ||
      input.source_context?.trigger ||
      input.trigger ||
      'manual_trigger',
    80
  ).toLowerCase() || 'manual_trigger'
  const groupingIdentity = grouping.knowledge_group_key || `legacy:${sku}:${modelKey}`
  return `product-ai:${groupingIdentity}:${knowledgeType}:${dnaIdentity}:${triggerReason}`
}

export function retryProviderOrder(value) {
  const result = [...DEFAULT_PROVIDER_ORDER]
  for (const provider of providerOrder(value)) {
    if (!result.includes(provider)) result.push(provider)
  }
  return result
}

export function referenceImageAuditRows(referenceImages = []) {
  const rows = []
  for (const item of Array.isArray(referenceImages) ? referenceImages : []) {
    const imageId = Number(item?.image_id)
    rows.push({
      image_id: Number.isFinite(imageId) ? imageId : null,
      source_status: cleanText(item?.source_status, 80),
      content_type: cleanText(item?.content_type, 120),
      content_hash: cleanText(item?.content_hash, 160),
      dna_version: cleanText(item?.dna_version, 80),
      width: Number(item?.width || 0) || 0,
      height: Number(item?.height || 0) || 0,
      metadata_flags: Array.isArray(item?.metadata_flags)
        ? item.metadata_flags.map(flag => cleanText(flag, 80)).filter(Boolean)
        : [],
      is_exact_reference: Boolean(item?.is_exact_reference),
      allowlist_exact_reference: item?.allowlist_exact_reference == null ? null : Boolean(item.allowlist_exact_reference),
      allowlist_reject_reasons: Array.isArray(item?.allowlist_reject_reasons)
        ? item.allowlist_reject_reasons.map(reason => cleanText(reason, 80)).filter(Boolean)
        : []
    })
  }
  return rows
}

export function buildGroundingAuditSnapshot(grounding = {}, extras = {}) {
  const referenceImages = referenceImageAuditRows(grounding.reference_images)
  const referenceImageIds = referenceImages
    .map(row => Number(row.image_id))
    .filter(Number.isFinite)
  return {
    grounding_content_hash_used: cleanText(grounding?.content_hash, 160),
    grounding_dna_version_used: cleanText(grounding?.dna_version, 80),
    reference_image_ids_used: referenceImageIds,
    exact_reference_image_count: Number(grounding?.exact_reference_image_count || 0),
    reference_images_used: referenceImages,
    live_recheck_performed_at: cleanText(extras.live_recheck_performed_at, 80),
    live_recheck_result: cleanText(extras.live_recheck_result, 80),
    generated_at: cleanText(extras.generated_at, 80)
  }
}

export function addColumnIfMissing(env, tableName, definition) {
  return env.DB.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${definition}`).run().catch(error => {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  })
}

export function publicJob(row = {}, includeLease = false) {
  const result = {
    id: row.id,
    job_type: row.job_type,
    status: row.status,
    idempotency_key: row.idempotency_key,
    semantic_idempotency_key: row.semantic_idempotency_key || '',
    sku: row.sku,
    model_key: row.model_key,
    knowledge_type: row.knowledge_type,
    locale: row.locale,
    priority: Number(row.priority || 100),
    payload: parseJson(row.payload_json, {}),
    result: parseJson(row.result_json, {}),
    error_code: row.error_code || '',
    error_message: row.error_message || '',
    attempt_count: Number(row.attempt_count || 0),
    max_attempts: Number(row.max_attempts || 3),
    lease_owner: row.lease_owner || '',
    lease_expires_at: row.lease_expires_at || null,
    next_retry_at: row.next_retry_at || null,
    source_visual_dna_id: row.source_visual_dna_id == null ? null : Number(row.source_visual_dna_id),
    dna_version: normalizeDnaVersion(row.dna_version) || cleanText(row.dna_version, 80),
    knowledge_group_key: cleanText(row.knowledge_group_key, 320),
    knowledge_group_scope: cleanText(row.knowledge_group_scope, 40),
    knowledge_id: row.knowledge_id == null ? null : Number(row.knowledge_id),
    created_by: row.created_by || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at || null
  }
  if (includeLease) result.lease_token = row.lease_token || ''
  return result
}

export function isPlaceholderText(value, limit = 500) {
  return PLACEHOLDER_TEXT_KEYS.has(placeholderTextKey(value, limit))
}

export function knowledgeDraftLooksPlaceholder(value = {}) {
  const title = cleanText(value?.title, 500)
  const summary = cleanText(value?.summary, 2000)
  const contentText = cleanText(value?.content_text, 30000)
  if (!title && !summary && !contentText) return false
  if (isPlaceholderText(contentText, 30000)) return true
  if (isPlaceholderText(title, 500) && (!summary || isPlaceholderText(summary, 2000))) return true
  return false
}

export function validGeneratedResult(value) {
  return value && typeof value === 'object' &&
    cleanText(value.title, 500) &&
    !isPlaceholderText(value.title, 500) &&
    cleanText(value.content_text, 30000) &&
    !isPlaceholderText(value.content_text, 30000) &&
    (!cleanText(value.summary, 2000) || !isPlaceholderText(value.summary, 2000)) &&
    value.content_json != null
}

export function safeRunnerResult(value) {
  if (!value || typeof value !== 'object') return {}
  const result = { ...value }
  delete result.lease_token
  return result
}