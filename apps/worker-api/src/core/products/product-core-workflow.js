import {
  BUNDLE_CONTENTS_TYPE,
  bundleContentsText,
  bundleFactsPresent,
  normalizeBundleFacts
} from './product-knowledge-fact-core.js'

const KNOWLEDGE_TYPES = new Set([
  'usage',
  'compatibility',
  'installation',
  'wiring_diagram',
  'safety_warning',
  'faq',
  'troubleshooting',
  BUNDLE_CONTENTS_TYPE
])

const VERBATIM_TYPES = new Set(['installation', 'wiring_diagram'])
const FINAL_KNOWLEDGE_STATES = new Set(['approved', 'superseded'])
let schemaReady = false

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

function productKeyFor(sku, modelKey, explicit = '') {
  const given = cleanText(explicit, 300)
  if (given) return given
  return `${cleanText(sku, 160)}::${cleanText(modelKey, 160)}`
}

function normalizeDnaVersion(value) {
  const text = cleanText(value, 80).toLowerCase()
  if (!text) return ''
  const prefixed = text.match(/^dna-v(\d+)$/)
  if (prefixed) return `dna-v${Number(prefixed[1])}`
  const numeric = text.match(/^(\d+)$/)
  if (numeric) return `dna-v${Number(numeric[1])}`
  return ''
}

function dnaVersionNumber(value) {
  const normalized = normalizeDnaVersion(value)
  const match = normalized.match(/^dna-v(\d+)$/)
  return match ? Number(match[1]) : 0
}

function dnaVersionAliases(value) {
  const normalized = normalizeDnaVersion(value)
  const num = dnaVersionNumber(normalized)
  return [...new Set([normalized, num ? String(num) : ''].filter(Boolean))]
}

function visualDnaFromInput(input = {}) {
  const base = input.visual_dna_json || input.visual_dna || input.dna || {}
  const topLevel = {}
  for (const key of [
    'product_name',
    'shape_anchor',
    'color_anchor',
    'material_anchor',
    'size_anchor',
    'visible_text',
    'must_preserve_parts',
    'do_not_list',
    'reference_images'
  ]) {
    if (input[key] !== undefined) topLevel[key] = input[key]
  }
  return base && typeof base === 'object' && !Array.isArray(base)
    ? { ...topLevel, ...base }
    : topLevel
}

async function addColumnIfMissing(env, tableName, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${definition}`).run()
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  }
}

export async function ensureProductCoreWorkflowSchema(env) {
  if (schemaReady) return
  await addColumnIfMissing(env, 'product_visual_dna', "model_key TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_visual_dna', "content_hash TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_visual_dna', "important_parts_hash TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_visual_dna', 'knowledge_review_required INTEGER NOT NULL DEFAULT 0')
  await addColumnIfMissing(env, 'product_knowledge', "model_key TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_knowledge', "knowledge_type TEXT NOT NULL DEFAULT 'usage'")
  await addColumnIfMissing(env, 'product_knowledge', "content_text TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_knowledge', "content_json TEXT NOT NULL DEFAULT '{}'")
  await addColumnIfMissing(env, 'product_knowledge', 'approved_verbatim INTEGER NOT NULL DEFAULT 0')
  await addColumnIfMissing(env, 'product_knowledge', 'source_visual_dna_id INTEGER')
  await addColumnIfMissing(env, 'product_knowledge', 'superseded_by_id INTEGER')
  await addColumnIfMissing(env, 'product_knowledge', "rejection_reason TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_knowledge', "submitted_at TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_knowledge', "reviewed_by TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_knowledge', "reviewed_at TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_knowledge', "content_hash TEXT DEFAULT ''")
  await env.DB.prepare(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_product_visual_dna_sku_model_version
    ON product_visual_dna(sku, model_key, dna_version)
    WHERE COALESCE(sku, '') <> '' AND COALESCE(model_key, '') <> ''
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_visual_dna_review
    ON product_visual_dna(knowledge_review_required, approval_status, updated_at)
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_knowledge_workflow
    ON product_knowledge(sku, model_key, knowledge_type, approval_status, updated_at)
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_knowledge_review
    ON product_knowledge(approval_status, updated_at)
  `).run()
  schemaReady = true
}

export async function recordProductEvent(env, event = {}) {
  const eventId = cleanText(event.event_id, 120) || crypto.randomUUID()
  await env.DB.prepare(`
    INSERT INTO product_knowledge_events
      (event_id, product_key, sku, entity_type, entity_id, event_type, actor_type, actor_id, source, event_payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
  `).bind(
    eventId,
    cleanText(event.product_key, 300),
    cleanText(event.sku, 160),
    cleanText(event.entity_type, 80),
    cleanText(event.entity_id, 80),
    cleanText(event.event_type, 120),
    cleanText(event.actor_type || 'system', 40),
    cleanText(event.actor_id, 160),
    cleanText(event.source || 'product_core', 120),
    jsonText(event.payload || {})
  ).run()
  return eventId
}

function pickImportantDnaParts(input = {}, dna = {}) {
  return {
    must_preserve_parts:
      input.must_preserve_parts ??
      dna.must_preserve_parts ??
      dna.brand_guard?.must_preserve_parts ??
      dna.visual_guard?.must_preserve_parts ??
      [],
    shape_anchor:
      input.shape_anchor ??
      dna.shape_anchor ??
      dna.product_shape?.shape_anchor ??
      dna.composition?.shape_anchor ??
      null,
    color_anchor: input.color_anchor ?? dna.color_anchor ?? dna.color_constraints ?? null,
    material_anchor: input.material_anchor ?? dna.material_anchor ?? null,
    size_anchor: input.size_anchor ?? dna.size_anchor ?? dna.critical_dimensions ?? null,
    visible_text: input.visible_text ?? dna.visible_text ?? dna.brand_marks ?? [],
    do_not_list: input.do_not_list ?? dna.do_not_list ?? []
  }
}

function normalizeDnaInput(input = {}) {
  const dna = visualDnaFromInput(input)
  const sku = cleanText(input.sku || input.internal_sku || input.model_sku, 160)
  const modelKey = cleanText(input.model_key || input.model || input.model_id || input.platform_variation_id, 160)
  const dnaVersion = normalizeDnaVersion(input.dna_version ?? input.version)
  const approvalStatusInput = cleanText(input.approval_status || input.status || dna.approval_status || dna.status, 60).toLowerCase()
  const approvalStatus = approvalStatusInput || (input.approved_by && input.approved_at ? 'approved' : '')
  return {
    sku,
    model_key: modelKey,
    dna_version: dnaVersion,
    approval_status: approvalStatus,
    product_key: productKeyFor(sku, modelKey, input.product_key),
    product_id: cleanText(input.product_id, 160),
    platform: cleanText(input.platform, 60).toLowerCase(),
    shop_id: cleanText(input.shop_id || input.shop, 160),
    platform_item_id: cleanText(input.platform_item_id || input.item_id, 160),
    imageflow_dna_id: cleanText(input.imageflow_dna_id || input.dna_id, 160),
    imageflow_run_id: cleanText(input.imageflow_run_id || input.run_id, 160),
    visual_dna: dna,
    color_palette: input.color_palette || dna.color_palette || [],
    composition: input.composition || dna.composition || {},
    product_shape: input.product_shape || dna.product_shape || {},
    brand_guard: input.brand_guard || dna.brand_guard || {},
    source_assets: input.source_assets || input.assets || input.reference_images || dna.source_assets || dna.reference_images || [],
    important_parts: pickImportantDnaParts(input, dna),
    notes: cleanText(input.notes, 2000),
    created_by: cleanText(input.created_by || input.actor_id || input.approved_by, 160),
    approved_by: cleanText(input.approved_by, 160),
    approved_at: cleanText(input.approved_at, 80)
  }
}

function dnaRow(row = {}) {
  return {
    ...row,
    dna_version: normalizeDnaVersion(row.dna_version) || cleanText(row.dna_version, 80),
    dna_version_number: dnaVersionNumber(row.dna_version),
    knowledge_review_required: Number(row.knowledge_review_required || 0) === 1,
    visual_dna: parseJson(row.visual_dna_json, {}),
    color_palette: parseJson(row.color_palette_json, []),
    composition: parseJson(row.composition_json, {}),
    product_shape: parseJson(row.product_shape_json, {}),
    brand_guard: parseJson(row.brand_guard_json, {}),
    source_assets: parseJson(row.source_assets_json, [])
  }
}

function conflictResult(error, details = {}) {
  return { ok: false, status: 409, error, details }
}

export async function syncApprovedVisualDna(env, input = {}, actor = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const row = normalizeDnaInput(input)
  if (row.approval_status !== 'approved') {
    await recordProductEvent(env, {
      product_key: row.product_key,
      sku: row.sku,
      entity_type: 'visual_dna',
      event_type: 'visual_dna_sync_rejected',
      actor_type: actor.type,
      actor_id: actor.id,
      source: 'imageflow',
      payload: { reason: 'dna_not_approved', status: row.approval_status }
    })
    return { ok: false, status: 422, error: 'dna_not_approved' }
  }
  if (!row.sku || !row.model_key || !row.dna_version) {
    return { ok: false, status: 400, error: 'sku_model_version_required' }
  }
  const versionAliases = dnaVersionAliases(row.dna_version)
  const versionPlaceholders = versionAliases.map(() => '?').join(',')

  const contentHash = await hashText(jsonText({
    visual_dna: row.visual_dna,
    color_palette: row.color_palette,
    composition: row.composition,
    product_shape: row.product_shape,
    brand_guard: row.brand_guard,
    source_assets: row.source_assets
  }))
  const importantHash = await hashText(jsonText(row.important_parts))

  const skuVersionConflict = await env.DB.prepare(`
    SELECT id, sku, model_key, dna_version
    FROM product_visual_dna
    WHERE sku = ? AND CAST(dna_version AS TEXT) IN (${versionPlaceholders}) AND COALESCE(model_key, '') <> ?
    LIMIT 1
  `).bind(row.sku, ...versionAliases, row.model_key).first()
  if (skuVersionConflict) {
    await recordProductEvent(env, {
      product_key: row.product_key,
      sku: row.sku,
      entity_type: 'visual_dna',
      entity_id: String(skuVersionConflict.id),
      event_type: 'visual_dna_sync_conflict',
      actor_type: actor.type,
      actor_id: actor.id,
      source: 'imageflow',
      payload: { reason: 'sku_model_conflict', requested_model: row.model_key, existing_model: skuVersionConflict.model_key, dna_version: row.dna_version }
    })
    return conflictResult('sku_model_conflict', { existing: skuVersionConflict, requested_model: row.model_key })
  }

  const existing = await env.DB.prepare(`
    SELECT *
    FROM product_visual_dna
    WHERE sku = ? AND model_key = ? AND CAST(dna_version AS TEXT) IN (${versionPlaceholders})
    LIMIT 1
  `).bind(row.sku, row.model_key, ...versionAliases).first()
  if (existing) {
    if (cleanText(existing.content_hash) && existing.content_hash !== contentHash) {
      await recordProductEvent(env, {
        product_key: row.product_key,
        sku: row.sku,
        entity_type: 'visual_dna',
        entity_id: String(existing.id),
        event_type: 'visual_dna_sync_conflict',
        actor_type: actor.type,
        actor_id: actor.id,
        source: 'imageflow',
        payload: { reason: 'dna_version_content_conflict', existing_hash: existing.content_hash, incoming_hash: contentHash }
      })
      return conflictResult('dna_version_content_conflict', { id: existing.id, dna_version: row.dna_version })
    }
    await recordProductEvent(env, {
      product_key: row.product_key,
      sku: row.sku,
      entity_type: 'visual_dna',
      entity_id: String(existing.id),
      event_type: 'visual_dna_sync_idempotent',
      actor_type: actor.type,
      actor_id: actor.id,
      source: 'imageflow',
      payload: { dna_version: row.dna_version }
    })
    return { ok: true, action: 'unchanged', visual_dna: dnaRow(existing) }
  }

  const previous = await env.DB.prepare(`
    SELECT id, important_parts_hash
    FROM product_visual_dna
    WHERE sku = ? AND model_key = ? AND approval_status = 'approved'
    ORDER BY CAST(REPLACE(CAST(dna_version AS TEXT), 'dna-v', '') AS INTEGER) DESC, id DESC
    LIMIT 1
  `).bind(row.sku, row.model_key).first()
  const knowledgeReviewRequired = Boolean(previous?.important_parts_hash && previous.important_parts_hash !== importantHash)

  const result = await env.DB.prepare(`
    INSERT INTO product_visual_dna
      (product_key, sku, internal_sku, product_id, platform, shop_id, platform_item_id,
       model_key, imageflow_dna_id, imageflow_run_id, dna_version, approval_status,
       approved_by, approved_at, visual_dna_json, color_palette_json, composition_json,
       product_shape_json, brand_guard_json, source_assets_json, notes, created_by,
       content_hash, important_parts_hash, knowledge_review_required, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    row.product_key,
    row.sku,
    row.sku,
    row.product_id,
    row.platform,
    row.shop_id,
    row.platform_item_id,
    row.model_key,
    row.imageflow_dna_id,
    row.imageflow_run_id,
    row.dna_version,
    row.approved_by || actor.id || row.created_by,
    row.approved_at || new Date().toISOString(),
    jsonText(row.visual_dna),
    jsonText(row.color_palette, []),
    jsonText(row.composition),
    jsonText(row.product_shape),
    jsonText(row.brand_guard),
    jsonText(row.source_assets, []),
    row.notes,
    row.created_by || actor.id,
    contentHash,
    importantHash,
    knowledgeReviewRequired ? 1 : 0
  ).run()
  const id = result?.meta?.last_row_id
  await recordProductEvent(env, {
    product_key: row.product_key,
    sku: row.sku,
    entity_type: 'visual_dna',
    entity_id: String(id || ''),
    event_type: 'visual_dna_synced',
    actor_type: actor.type,
    actor_id: actor.id,
    source: 'imageflow',
    payload: { dna_version: row.dna_version, knowledge_review_required: knowledgeReviewRequired, previous_visual_dna_id: previous?.id || null }
  })
  const saved = await env.DB.prepare(`SELECT * FROM product_visual_dna WHERE id = ?`).bind(id).first()
  return { ok: true, action: 'inserted', knowledge_review_required: knowledgeReviewRequired, visual_dna: dnaRow(saved) }
}

export async function getVisualDnaForSku(env, sku, options = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const cleanSku = cleanText(sku, 160)
  const modelKey = cleanText(options.model_key || options.model, 160)
  const query = modelKey
    ? `SELECT * FROM product_visual_dna WHERE sku = ? AND model_key = ? AND approval_status = 'approved' ORDER BY CAST(REPLACE(CAST(dna_version AS TEXT), 'dna-v', '') AS INTEGER) DESC, id DESC LIMIT 1`
    : `SELECT * FROM product_visual_dna WHERE sku = ? AND approval_status = 'approved' ORDER BY CAST(REPLACE(CAST(dna_version AS TEXT), 'dna-v', '') AS INTEGER) DESC, id DESC LIMIT 1`
  const row = modelKey
    ? await env.DB.prepare(query).bind(cleanSku, modelKey).first()
    : await env.DB.prepare(query).bind(cleanSku).first()
  return row ? dnaRow(row) : null
}

export async function getVisualDnaEvents(env, id) {
  await ensureProductCoreWorkflowSchema(env)
  const visualDna = await env.DB.prepare(`SELECT id, product_key, sku FROM product_visual_dna WHERE id = ?`).bind(id).first()
  if (!visualDna) return null
  const { results } = await env.DB.prepare(`
    SELECT id, event_id, event_type, actor_type, actor_id, source, event_payload_json, created_at
    FROM product_knowledge_events
    WHERE entity_type = 'visual_dna' AND entity_id = ?
    ORDER BY id DESC
    LIMIT 100
  `).bind(String(id)).all()
  return {
    visual_dna_id: Number(id),
    product_key: visualDna.product_key,
    sku: visualDna.sku,
    events: (results || []).map(event => ({
      ...event,
      event_payload: parseJson(event.event_payload_json, {})
    }))
  }
}

function normalizeKnowledgeInput(input = {}, base = {}) {
  const sku = cleanText(input.sku ?? base.sku, 160)
  const modelKey = cleanText(input.model_key ?? input.model ?? base.model_key, 160)
  const knowledgeType = cleanText(input.knowledge_type ?? input.type ?? base.knowledge_type ?? 'usage', 80).toLowerCase()
  const contentValue = input.content_json ?? input.content ?? parseJson(base.content_json, {})
  const contentText = cleanText(input.content_text ?? (typeof input.content === 'string' ? input.content : base.content_text), 30000)
  const normalizedBundleFacts = knowledgeType === BUNDLE_CONTENTS_TYPE ? normalizeBundleFacts(contentValue) : null
  return {
    product_key: productKeyFor(sku, modelKey, input.product_key ?? base.product_key),
    sku,
    model_key: modelKey,
    locale: cleanText(input.locale ?? base.locale ?? 'vi-VN', 20) || 'vi-VN',
    knowledge_type: knowledgeType,
    title: cleanText(input.title ?? base.title, 500),
    summary: cleanText(input.summary ?? base.summary, 2000),
    content_text: knowledgeType === BUNDLE_CONTENTS_TYPE ? cleanText(contentText || bundleContentsText(normalizedBundleFacts), 30000) : contentText,
    content_json: normalizedBundleFacts || contentValue || {},
    approved_verbatim: input.approved_verbatim ?? base.approved_verbatim,
    source_visual_dna_id: input.source_visual_dna_id ?? base.source_visual_dna_id ?? null,
    created_by: cleanText(input.created_by ?? base.created_by, 160)
  }
}

function validateKnowledgeInput(row) {
  if (!row.sku || !row.model_key) return 'sku_model_required'
  if (!KNOWLEDGE_TYPES.has(row.knowledge_type)) return 'knowledge_type_invalid'
  const verbatim = row.approved_verbatim === true || row.approved_verbatim === 1 || row.approved_verbatim === '1'
  if (verbatim && !VERBATIM_TYPES.has(row.knowledge_type)) return 'approved_verbatim_type_not_supported'
  if (row.knowledge_type === BUNDLE_CONTENTS_TYPE && !bundleFactsPresent(normalizeBundleFacts(row.content_json))) return 'bundle_contents_empty'
  return ''
}

function typePayloadColumns(type, contentJson) {
  const blankArray = '[]'
  const asArray = Array.isArray(contentJson) ? contentJson : [contentJson].filter(Boolean)
  const bundleFacts = type === BUNDLE_CONTENTS_TYPE ? normalizeBundleFacts(contentJson) : null
  return {
    uses_json: type === 'usage' ? jsonText(asArray, []) : blankArray,
    compatibility_json: type === 'compatibility' ? jsonText(asArray, []) : blankArray,
    instructions_json: type === 'installation' ? jsonText(asArray, []) : blankArray,
    diagrams_json: type === 'wiring_diagram' ? jsonText(asArray, []) : blankArray,
    warnings_json: type === 'safety_warning' ? jsonText(asArray, []) : blankArray,
    faq_json: type === 'faq' ? jsonText(asArray, []) : blankArray,
    structured_facts_json: type === 'troubleshooting'
      ? jsonText({ troubleshooting: asArray })
      : type === BUNDLE_CONTENTS_TYPE
        ? jsonText(bundleFacts)
        : '{}'
  }
}

function knowledgeRow(row = {}) {
  return {
    ...row,
    approved_verbatim: Number(row.approved_verbatim || 0) === 1,
    content_json: parseJson(row.content_json, {}),
    uses: parseJson(row.uses_json, []),
    compatibility: parseJson(row.compatibility_json, []),
    instructions: parseJson(row.instructions_json, []),
    diagrams: parseJson(row.diagrams_json, []),
    warnings: parseJson(row.warnings_json, []),
    faq: parseJson(row.faq_json, []),
    structured_facts: parseJson(row.structured_facts_json, {})
  }
}

export async function createProductKnowledge(env, input = {}, actor = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const row = normalizeKnowledgeInput(input)
  const validationError = validateKnowledgeInput(row)
  if (validationError) return { ok: false, status: 400, error: validationError }
  const versionRow = await env.DB.prepare(`
    SELECT COALESCE(MAX(knowledge_version), 0) + 1 AS next_version
    FROM product_knowledge
    WHERE product_key = ? AND locale = ?
  `).bind(row.product_key, row.locale).first()
  const knowledgeVersion = Number(versionRow?.next_version || 1)
  const contentHash = await hashText(jsonText({ text: row.content_text, content: row.content_json }))
  const mapped = typePayloadColumns(row.knowledge_type, row.content_json)
  const result = await env.DB.prepare(`
    INSERT INTO product_knowledge
      (product_key, sku, internal_sku, model_key, locale, knowledge_version, approval_status,
       knowledge_type, title, summary, content_text, content_json, approved_verbatim, source_visual_dna_id,
       uses_json, compatibility_json, instructions_json, diagrams_json, warnings_json, faq_json,
       structured_facts_json, search_text, created_by, content_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    row.product_key,
    row.sku,
    row.sku,
    row.model_key,
    row.locale,
    knowledgeVersion,
    row.knowledge_type,
    row.title,
    row.summary,
    row.content_text,
    jsonText(row.content_json),
    row.approved_verbatim ? 1 : 0,
    row.source_visual_dna_id,
    mapped.uses_json,
    mapped.compatibility_json,
    mapped.instructions_json,
    mapped.diagrams_json,
    mapped.warnings_json,
    mapped.faq_json,
    mapped.structured_facts_json,
    [row.title, row.summary, row.content_text, row.sku, row.model_key].filter(Boolean).join(' '),
    row.created_by || actor.id,
    contentHash
  ).run()
  const id = result?.meta?.last_row_id
  await recordProductEvent(env, {
    product_key: row.product_key,
    sku: row.sku,
    entity_type: 'product_knowledge',
    entity_id: String(id || ''),
    event_type: 'knowledge_created',
    actor_type: actor.type,
    actor_id: actor.id,
    payload: { knowledge_type: row.knowledge_type, approval_status: 'draft' }
  })
  return { ok: true, knowledge: await getKnowledgeById(env, id) }
}

export async function getKnowledgeById(env, id) {
  await ensureProductCoreWorkflowSchema(env)
  const row = await env.DB.prepare(`SELECT * FROM product_knowledge WHERE id = ?`).bind(id).first()
  return row ? knowledgeRow(row) : null
}

export async function patchProductKnowledge(env, id, input = {}, actor = {}) {
  const existing = await getKnowledgeById(env, id)
  if (!existing) return { ok: false, status: 404, error: 'knowledge_not_found' }
  if (existing.approval_status !== 'draft') return { ok: false, status: 409, error: 'knowledge_state_not_editable', current_state: existing.approval_status }
  const row = normalizeKnowledgeInput(input, existing)
  const validationError = validateKnowledgeInput(row)
  if (validationError) return { ok: false, status: 400, error: validationError }
  const contentHash = await hashText(jsonText({ text: row.content_text, content: row.content_json }))
  const mapped = typePayloadColumns(row.knowledge_type, row.content_json)
  await env.DB.prepare(`
    UPDATE product_knowledge
    SET sku = ?, internal_sku = ?, model_key = ?, locale = ?, knowledge_type = ?, title = ?, summary = ?,
        content_text = ?, content_json = ?, approved_verbatim = ?, source_visual_dna_id = ?,
        uses_json = ?, compatibility_json = ?, instructions_json = ?, diagrams_json = ?, warnings_json = ?,
        faq_json = ?, structured_facts_json = ?, search_text = ?, content_hash = ?, updated_at = datetime('now', '+7 hours')
    WHERE id = ?
  `).bind(
    row.sku,
    row.sku,
    row.model_key,
    row.locale,
    row.knowledge_type,
    row.title,
    row.summary,
    row.content_text,
    jsonText(row.content_json),
    row.approved_verbatim ? 1 : 0,
    row.source_visual_dna_id,
    mapped.uses_json,
    mapped.compatibility_json,
    mapped.instructions_json,
    mapped.diagrams_json,
    mapped.warnings_json,
    mapped.faq_json,
    mapped.structured_facts_json,
    [row.title, row.summary, row.content_text, row.sku, row.model_key].filter(Boolean).join(' '),
    contentHash,
    id
  ).run()
  await recordProductEvent(env, {
    product_key: row.product_key,
    sku: row.sku,
    entity_type: 'product_knowledge',
    entity_id: String(id),
    event_type: 'knowledge_updated',
    actor_type: actor.type,
    actor_id: actor.id,
    payload: { knowledge_type: row.knowledge_type }
  })
  return { ok: true, knowledge: await getKnowledgeById(env, id) }
}

async function transitionKnowledge(env, id, fromStates, toState, actor = {}, payload = {}) {
  const row = await getKnowledgeById(env, id)
  if (!row) return { ok: false, status: 404, error: 'knowledge_not_found' }
  if (!fromStates.includes(row.approval_status)) {
    return { ok: false, status: 409, error: 'knowledge_state_conflict', current_state: row.approval_status, expected: fromStates }
  }
  if (toState === 'approved') {
    await env.DB.prepare(`
      UPDATE product_knowledge
      SET approval_status = 'superseded', superseded_by_id = ?, updated_at = datetime('now', '+7 hours')
      WHERE id <> ? AND sku = ? AND model_key = ? AND locale = ? AND knowledge_type = ? AND approval_status = 'approved'
    `).bind(id, id, row.sku, row.model_key, row.locale, row.knowledge_type).run()
  }
  const submittedAt = toState === 'pending_review' ? "submitted_at = datetime('now', '+7 hours')," : ''
  const reviewSql = FINAL_KNOWLEDGE_STATES.has(toState) || toState === 'rejected'
    ? "reviewed_by = ?, reviewed_at = datetime('now', '+7 hours'),"
    : "reviewed_by = reviewed_by,"
  const sql = `
    UPDATE product_knowledge
    SET approval_status = ?,
        ${submittedAt}
        ${reviewSql}
        approved_by = CASE WHEN ? = 'approved' THEN ? ELSE approved_by END,
        approved_at = CASE WHEN ? = 'approved' THEN datetime('now', '+7 hours') ELSE approved_at END,
        rejection_reason = CASE WHEN ? = 'rejected' THEN ? ELSE rejection_reason END,
        updated_at = datetime('now', '+7 hours')
    WHERE id = ?
  `
  const params = FINAL_KNOWLEDGE_STATES.has(toState) || toState === 'rejected'
    ? [toState, actor.id || '', toState, actor.id || '', toState, toState, cleanText(payload.reason, 2000), id]
    : [toState, toState, actor.id || '', toState, toState, cleanText(payload.reason, 2000), id]
  await env.DB.prepare(sql).bind(...params).run()
  await recordProductEvent(env, {
    product_key: row.product_key,
    sku: row.sku,
    entity_type: 'product_knowledge',
    entity_id: String(id),
    event_type: `knowledge_${toState}`,
    actor_type: actor.type,
    actor_id: actor.id,
    payload: { from: row.approval_status, to: toState, knowledge_type: row.knowledge_type, reason: cleanText(payload.reason, 2000) }
  })
  return { ok: true, knowledge: await getKnowledgeById(env, id) }
}

export function submitProductKnowledgeReview(env, id, actor) {
  return transitionKnowledge(env, id, ['draft'], 'pending_review', actor)
}

export function approveProductKnowledge(env, id, actor) {
  return transitionKnowledge(env, id, ['pending_review'], 'approved', actor)
}

export function rejectProductKnowledge(env, id, actor, payload = {}) {
  return transitionKnowledge(env, id, ['pending_review'], 'rejected', actor, payload)
}

export async function listProductKnowledge(env, filters = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const conds = []
  const params = []
  if (filters.sku) {
    conds.push('sku = ?')
    params.push(cleanText(filters.sku, 160))
  }
  if (filters.model_key || filters.model) {
    conds.push('model_key = ?')
    params.push(cleanText(filters.model_key || filters.model, 160))
  }
  if (filters.knowledge_type || filters.type) {
    conds.push('knowledge_type = ?')
    params.push(cleanText(filters.knowledge_type || filters.type, 80).toLowerCase())
  }
  if (filters.status && filters.status !== 'all') {
    conds.push('approval_status = ?')
    params.push(cleanText(filters.status, 80))
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 100)
  const { results } = await env.DB.prepare(`
    SELECT *
    FROM product_knowledge
    ${where}
    ORDER BY CASE approval_status WHEN 'pending_review' THEN 0 WHEN 'draft' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
             datetime(COALESCE(NULLIF(updated_at, ''), created_at)) DESC,
             id DESC
    LIMIT ?
  `).bind(...params, limit).all()
  return (results || []).map(knowledgeRow)
}

export async function productKnowledgeSummary(env) {
  await ensureProductCoreWorkflowSchema(env)
  const { results } = await env.DB.prepare(`
    SELECT approval_status, COUNT(*) AS count
    FROM product_knowledge
    GROUP BY approval_status
  `).all()
  return Object.fromEntries((results || []).map(row => [row.approval_status || 'unknown', Number(row.count || 0)]))
}
