import { ensureProductCoreWorkflowSchema } from './product-core-workflow.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'
import { normalizeKnowledgeGroupScope } from './product-knowledge-group-core.js'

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

function likePattern(value, limit = 200) {
  const cleaned = cleanText(value, limit).replace(/[\\%_]/g, match => `\\${match}`)
  return cleaned ? `%${cleaned}%` : ''
}

function enabledFlag(value) {
  const normalized = cleanText(value, 20).toLowerCase()
  return ['1', 'true', 'yes', 'current', 'canonical'].includes(normalized)
}

function dnaVersionRank(value) {
  const match = String(value || '').match(/(\d+)/)
  return match ? Number(match[1]) : 0
}

function rowTimestamp(row = {}) {
  const value = row.updated_at || row.created_at || ''
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : 0
}

function rowIdentity(row = {}) {
  return [
    cleanText(row.knowledge_group_key, 320) || cleanText(row.sku || row.internal_sku, 160),
    cleanText(row.model_key, 160),
    cleanText(row.knowledge_type || row.type, 80).toLowerCase()
  ].join('|')
}

function hasSourceTextCorruption(row = {}) {
  const text = [row.title, row.summary, row.content_text, row.search_text].map(value => cleanText(value, 5000)).join('\n')
  const brokenMatches = text.match(/[A-Za-z\u00c0-\u1ef9]\?|[^\s]\?[^\s]?/g) || []
  return brokenMatches.length >= 2 || /\?\?+/.test(text)
}

function textQuality(row = {}) {
  const explicit = cleanText(row.text_quality_status, 80).toLowerCase()
  if (explicit) {
    return {
      status: explicit,
      reason: cleanText(row.text_quality_reason, 200) || (explicit === 'needs_resync' ? 'source_text_corrupt' : '')
    }
  }
  if (hasSourceTextCorruption(row)) {
    return { status: 'needs_resync', reason: 'source_text_corrupt' }
  }
  return { status: 'ok', reason: '' }
}

function safeTitle(row = {}) {
  const type = cleanText(row.knowledge_type || row.type || 'knowledge', 80).replace(/_/g, ' ')
  const sku = cleanText(row.sku || row.internal_sku || row.model_key || 'product', 160)
  const model = cleanText(row.model_key, 160)
  return [type, sku, model].filter(Boolean).join(' - ')
}

function knowledgeRow(row = {}) {
  const quality = textQuality(row)
  const needsResync = quality.status === 'needs_resync'
  return {
    ...row,
    title: needsResync ? safeTitle(row) : row.title,
    summary: needsResync ? 'Nội dung nguồn cần được kiểm tra lại trong Product Core.' : row.summary,
    content_text: needsResync ? '' : row.content_text,
    search_text: needsResync ? '' : row.search_text,
    text_quality_status: quality.status,
    text_quality_reason: quality.reason,
    approved_verbatim: Number(row.approved_verbatim || 0) === 1,
    source_dna_version: normalizeDnaVersion(row.source_dna_version) || cleanText(row.source_dna_version, 80),
    is_stale: Number(row.is_stale || 0) === 1,
    stale_reason: cleanText(row.stale_reason, 200),
    knowledge_group_key: cleanText(row.knowledge_group_key, 320),
    knowledge_group_scope: normalizeKnowledgeGroupScope(row.knowledge_group_scope, row.knowledge_group_key ? 'product' : ''),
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

function preferredCanonicalRow(left, right) {
  if (!right) return left
  const leftSource = Number(left.source_visual_dna_id || 0) > 0 ? 1 : 0
  const rightSource = Number(right.source_visual_dna_id || 0) > 0 ? 1 : 0
  if (leftSource !== rightSource) return leftSource > rightSource ? left : right
  const leftQuality = left.text_quality_status === 'needs_resync' ? 0 : 1
  const rightQuality = right.text_quality_status === 'needs_resync' ? 0 : 1
  if (leftQuality !== rightQuality) return leftQuality > rightQuality ? left : right
  const leftFresh = left.is_stale ? 0 : 1
  const rightFresh = right.is_stale ? 0 : 1
  if (leftFresh !== rightFresh) return leftFresh > rightFresh ? left : right
  const leftDna = dnaVersionRank(left.source_dna_version)
  const rightDna = dnaVersionRank(right.source_dna_version)
  if (leftDna !== rightDna) return leftDna > rightDna ? left : right
  const leftTime = rowTimestamp(left)
  const rightTime = rowTimestamp(right)
  if (leftTime !== rightTime) return leftTime > rightTime ? left : right
  return Number(left.id || 0) >= Number(right.id || 0) ? left : right
}

function canonicalRows(rows = []) {
  const selected = new Map()
  for (const row of rows) {
    const key = rowIdentity(row)
    selected.set(key, preferredCanonicalRow(row, selected.get(key)))
  }
  return [...selected.values()].sort((left, right) => {
    const statusOrder = { pending_review: 0, draft: 1, approved: 2 }
    const statusDelta = (statusOrder[left.approval_status] ?? 3) - (statusOrder[right.approval_status] ?? 3)
    if (statusDelta) return statusDelta
    return rowTimestamp(right) - rowTimestamp(left) || Number(right.id || 0) - Number(left.id || 0)
  })
}

function addLooseFilter(conds, params, value) {
  const pattern = likePattern(value)
  if (!pattern) return
  conds.push(`(
    COALESCE(sku, '') LIKE ? ESCAPE '\\' OR
    COALESCE(internal_sku, '') LIKE ? ESCAPE '\\' OR
    COALESCE(model_key, '') LIKE ? ESCAPE '\\' OR
    COALESCE(title, '') LIKE ? ESCAPE '\\' OR
    COALESCE(summary, '') LIKE ? ESCAPE '\\' OR
    COALESCE(content_text, '') LIKE ? ESCAPE '\\' OR
    COALESCE(search_text, '') LIKE ? ESCAPE '\\' OR
    COALESCE(knowledge_group_key, '') LIKE ? ESCAPE '\\'
  )`)
  params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern)
}

function filterRows(rows, filters = {}) {
  const qualityFilter = cleanText(filters.quality, 40).toLowerCase()
  const attentionFilter = cleanText(filters.attention, 40).toLowerCase()
  let filtered = rows
  if (qualityFilter === 'usable') {
    filtered = filtered.filter(row => row.text_quality_status !== 'needs_resync')
  }
  if (qualityFilter === 'needs_resync' || attentionFilter === 'needs_resync') {
    filtered = filtered.filter(row => row.text_quality_status === 'needs_resync')
  }
  if (enabledFlag(filters.canonical) || cleanText(filters.view, 40).toLowerCase() === 'canonical') {
    filtered = canonicalRows(filtered)
  }
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 100)
  return filtered.slice(0, limit)
}

export async function listProductKnowledge(env, filters = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const conds = []
  const params = []
  addLooseFilter(conds, params, filters.sku)
  addLooseFilter(conds, params, filters.q || filters.query || filters.search)
  if (filters.model_key || filters.model) {
    conds.push('model_key = ?')
    params.push(cleanText(filters.model_key || filters.model, 160))
  }
  if (filters.knowledge_group_key || filters.product_group_key) {
    conds.push('knowledge_group_key = ?')
    params.push(cleanText(filters.knowledge_group_key || filters.product_group_key, 320))
  }
  if (filters.knowledge_type || filters.type) {
    conds.push('knowledge_type = ?')
    params.push(cleanText(filters.knowledge_type || filters.type, 80).toLowerCase())
  }
  if (filters.status && filters.status !== 'all') {
    conds.push('approval_status = ?')
    params.push(cleanText(filters.status, 80))
  }
  const staleFilter = cleanText(filters.stale, 20).toLowerCase()
  if (['1', 'true', 'yes'].includes(staleFilter)) conds.push('is_stale = 1')
  if (['0', 'false', 'no'].includes(staleFilter)) conds.push('is_stale = 0')
  if (cleanText(filters.source, 40).toLowerCase() === 'imageflow') {
    conds.push('source_visual_dna_id IS NOT NULL AND source_visual_dna_id > 0')
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 100)
  const { results } = await env.DB.prepare(`SELECT * FROM product_knowledge ${where}
    ORDER BY CASE approval_status WHEN 'pending_review' THEN 0 WHEN 'draft' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
             datetime(COALESCE(NULLIF(updated_at, ''), created_at)) DESC, id DESC
    LIMIT ?`).bind(...params, limit).all()
  return filterRows((results || []).map(knowledgeRow), filters)
}

export async function productKnowledgeSummary(env) {
  await ensureProductCoreWorkflowSchema(env)
  const { results } = await env.DB.prepare(`SELECT approval_status, COUNT(*) AS count FROM product_knowledge GROUP BY approval_status`).all()
  const summary = Object.fromEntries((results || []).map(row => [row.approval_status || 'unknown', Number(row.count || 0)]))
  const stale = await env.DB.prepare(`SELECT COUNT(*) AS count FROM product_knowledge WHERE is_stale = 1`).first()
  summary.stale = Number(stale?.count || 0)
  return summary
}