import {
  approveProductKnowledge,
  createProductKnowledge,
  submitProductKnowledgeReview,
  syncApprovedVisualDna
} from './product-core-workflow.js'
import { recordProductEvent } from './product-core-event-core.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'

const BUNDLE_TYPES = new Set(['usage', 'compatibility', 'installation', 'wiring_diagram', 'safety_warning', 'faq', 'troubleshooting'])
const VERBATIM_TYPES = new Set(['installation', 'wiring_diagram', 'safety_warning'])
const EXACT_EVIDENCE_TYPES = new Set(['installation', 'wiring_diagram', 'safety_warning'])
const ITEM_ARRAY_KEYS = [
  'knowledge_items',
  'usage_items',
  'compatibility_items',
  'installation_items',
  'wiring_diagram_items',
  'safety_warning_items',
  'faq_items',
  'troubleshooting_items'
]

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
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

function explicitTrue(value) {
  if (value === true || value === 1) return true
  const text = cleanText(value, 20).toLowerCase()
  return text === 'true' || text === '1' || text === 'yes'
}

function knowledgeItems(input = {}) {
  return ITEM_ARRAY_KEYS.flatMap(key => Array.isArray(input[key]) ? input[key] : []).filter(Boolean)
}

function sourceAssets(item = {}, input = {}) {
  return [
    ...(Array.isArray(item.source_assets) ? item.source_assets : []),
    ...(Array.isArray(item.sources) ? item.sources : []),
    ...(Array.isArray(input.source_assets) ? input.source_assets : [])
  ].filter(Boolean)
}

function sourceType(asset = {}, item = {}) {
  const explicit = cleanText(asset.source_type || asset.type, 80).toLowerCase()
  if (explicit) return explicit
  if (asset.ai_generated || asset.generated_by_ai) return 'ai_reference_diagram'
  if (item.knowledge_type === 'wiring_diagram') return 'original_wiring_image'
  return 'source_document'
}

async function existingKnowledge(env, row) {
  const contentHash = await hashText(jsonText({ text: row.content_text, content: row.content_json }))
  return env.DB.prepare(`
    SELECT *
    FROM product_knowledge
    WHERE sku = ? AND model_key = ? AND knowledge_type = ? AND locale = ?
      AND COALESCE(source_dna_version, '') = ?
      AND content_hash = ? AND approval_status IN ('draft', 'pending_review', 'approved')
    ORDER BY id DESC
    LIMIT 1
  `).bind(row.sku, row.model_key, row.knowledge_type, row.locale, row.source_dna_version, contentHash).first()
}

function sourceHasExactEvidence(source = {}) {
  const uri = cleanText(source.url || source.uri || source.source_uri || source.file_url, 1000)
  const fileKey = cleanText(source.file_key || source.source_file_key || source.r2_key, 1000)
  const hash = cleanText(source.source_hash || source.hash || source.content_hash || source.image_hash, 160)
  const extractedText = cleanText(source.extracted_text || source.ocr_text || source.approved_text, 30000)
  return Boolean((uri || fileKey) && (hash || extractedText || explicitTrue(source.exact_source) || explicitTrue(source.approved_verbatim)))
}

function publishGate(item, row, input) {
  const approved = cleanText(item.approval_status || item.status, 40).toLowerCase() === 'approved'
  if (!approved) return { should_publish: false, blocked: false, error_code: '' }
  if (!EXACT_EVIDENCE_TYPES.has(row.knowledge_type)) return { should_publish: true, blocked: false, error_code: '' }
  if (!row.approved_verbatim) {
    return { should_publish: false, blocked: true, error_code: 'approved_verbatim_required' }
  }
  const exactSources = sourceAssets(item, input).filter(sourceHasExactEvidence)
  if (!exactSources.length) {
    return { should_publish: false, blocked: true, error_code: 'exact_source_required' }
  }
  return { should_publish: true, blocked: false, error_code: '' }
}

async function recordAutoPublishBlocked(env, row, knowledge, gate, actor) {
  await recordProductEvent(env, {
    product_key: row.product_key,
    sku: row.sku,
    entity_type: 'product_knowledge',
    entity_id: String(knowledge?.id || ''),
    event_type: 'knowledge_auto_publish_blocked',
    actor_type: actor.type,
    actor_id: actor.id,
    source: 'product_core',
    payload: {
      knowledge_type: row.knowledge_type,
      source_dna_version: row.source_dna_version,
      error_code: gate.error_code
    }
  })
}

async function upsertKnowledgeSource(env, source, context) {
  const uri = cleanText(source.url || source.uri || source.source_uri || source.file_url, 1000)
  const fileKey = cleanText(source.file_key || source.source_file_key || source.r2_key, 1000)
  const extractedText = cleanText(source.extracted_text || source.ocr_text, 30000)
  const hash = cleanText(source.source_hash || source.hash, 160) || await hashText(jsonText({ uri, fileKey, extractedText, metadata: source }))
  const type = sourceType(source, context.item)
  const existing = await env.DB.prepare(`
    SELECT id
    FROM product_knowledge_sources
    WHERE product_key = ? AND source_type = ? AND (source_hash = ? OR (source_uri <> '' AND source_uri = ?))
    LIMIT 1
  `).bind(context.product_key, type, hash, uri).first()
  if (existing?.id) {
    await env.DB.prepare(`
      UPDATE product_knowledge_sources
      SET product_knowledge_id = COALESCE(NULLIF(product_knowledge_id, 0), ?),
          source_status = ?,
          metadata_json = ?,
          notes = ?,
          updated_at = datetime('now', '+7 hours')
      WHERE id = ?
    `).bind(
      context.knowledge_id,
      cleanText(source.source_status || source.status || 'active', 40),
      jsonText(source.metadata || source),
      cleanText(source.notes || source.note, 2000),
      existing.id
    ).run()
    return { id: existing.id, action: 'updated', source_type: type }
  }
  const result = await env.DB.prepare(`
    INSERT INTO product_knowledge_sources
      (product_knowledge_id, product_key, sku, source_type, source_title, source_uri,
       source_file_key, source_hash, source_status, captured_at, extracted_text,
       metadata_json, notes, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    context.knowledge_id,
    context.product_key,
    context.sku,
    type,
    cleanText(source.title || source.source_title || source.name, 500),
    uri,
    fileKey,
    hash,
    cleanText(source.source_status || source.status || 'active', 40),
    cleanText(source.captured_at || source.created_at, 80),
    extractedText,
    jsonText(source.metadata || source),
    cleanText(source.notes || source.note, 2000),
    context.actor_id
  ).run()
  return { id: result?.meta?.last_row_id, action: 'inserted', source_type: type }
}

async function syncKnowledgeItem(env, input, item, visualDna, actor) {
  const knowledgeType = cleanText(item.knowledge_type || item.type, 80).toLowerCase()
  if (!BUNDLE_TYPES.has(knowledgeType)) return { ok: false, error: 'bundle_knowledge_type_not_supported', knowledge_type: knowledgeType }
  const contentJson = item.content_json || item.content || {}
  const row = {
    sku: cleanText(item.sku || input.sku || input.internal_sku, 160),
    model_key: cleanText(item.model_key || item.model || input.model_key || input.model, 160),
    product_key: cleanText(item.product_key || visualDna.product_key, 300),
    locale: cleanText(item.locale || 'vi-VN', 20) || 'vi-VN',
    knowledge_type: knowledgeType,
    title: cleanText(item.title, 500),
    summary: cleanText(item.summary, 2000),
    content_text: cleanText(item.content_text || (typeof item.content === 'string' ? item.content : ''), 30000),
    content_json: contentJson,
    approved_verbatim: VERBATIM_TYPES.has(knowledgeType) && explicitTrue(item.approved_verbatim),
    source_visual_dna_id: visualDna.id,
    source_dna_version: normalizeDnaVersion(item.source_dna_version || input.source_dna_version || visualDna.dna_version),
    knowledge_group_key: cleanText(item.knowledge_group_key || input.knowledge_group_key || visualDna.knowledge_group_key, 320),
    knowledge_group_scope: cleanText(item.knowledge_group_scope || input.knowledge_group_scope || visualDna.knowledge_group_scope, 40),
    created_by: cleanText(item.created_by || actor.id, 160)
  }
  const duplicate = await existingKnowledge(env, row)
  const created = duplicate
    ? { ok: true, action: 'unchanged', knowledge: duplicate }
    : await createProductKnowledge(env, row, actor)
  if (!created.ok) return created
  let knowledge = created.knowledge
  const sources = []
  for (const source of sourceAssets(item, input)) {
    sources.push(await upsertKnowledgeSource(env, source, {
      item: row,
      knowledge_id: knowledge.id,
      product_key: row.product_key,
      sku: row.sku,
      actor_id: actor.id
    }))
  }
  const gate = publishGate(item, row, input)
  let action = created.action || 'inserted'
  if (gate.should_publish && knowledge.approval_status !== 'approved') {
    if (knowledge.approval_status === 'draft') {
      knowledge = (await submitProductKnowledgeReview(env, knowledge.id, actor)).knowledge
    }
    if (knowledge.approval_status === 'pending_review') {
      knowledge = (await approveProductKnowledge(env, knowledge.id, actor)).knowledge
    }
    if (duplicate) action = 'promoted'
  } else if (gate.blocked) {
    await recordAutoPublishBlocked(env, row, knowledge, gate, actor)
  }
  return {
    ok: true,
    action,
    id: knowledge.id,
    approval_status: knowledge.approval_status,
    is_stale: Number(knowledge.is_stale || 0) === 1,
    knowledge,
    sources,
    error_code: gate.blocked ? gate.error_code : ''
  }
}

export async function syncApprovedVisualDnaBundle(env, input = {}, actor = {}) {
  const dnaResult = await syncApprovedVisualDna(env, input, actor)
  if (dnaResult.ok === false) return dnaResult
  const items = knowledgeItems(input)
  if (!items.length) return dnaResult
  const visualDna = dnaResult.visual_dna
  const knowledge = []
  for (const item of items) {
    knowledge.push(await syncKnowledgeItem(env, input, item, visualDna, actor))
  }
  return {
    ...dnaResult,
    knowledge_bundle: {
      ok: knowledge.every(item => item.ok),
      count: knowledge.length,
      items: knowledge
    }
  }
}