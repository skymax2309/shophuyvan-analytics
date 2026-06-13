import { ensureProductCoreWorkflowSchema } from './product-core-workflow.js'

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

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

async function hashText(value) {
  const bytes = new TextEncoder().encode(String(value || ''))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function normalizeUnmatchedInput(input = {}) {
  const channel = cleanText(input.channel || input.platform, 60).toLowerCase()
  const shopId = cleanText(input.shop_id || input.shop, 160)
  const rawText = cleanText(input.raw_text || input.text || input.message || input.question, 6000)
  const normalizedQuery = cleanText(
    input.normalized_query || rawText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
    6000
  )
  return {
    channel,
    shop_id: shopId,
    conversation_id: cleanText(input.conversation_id, 160),
    message_id: cleanText(input.message_id, 160),
    customer_id: cleanText(input.customer_id, 160),
    raw_text: rawText,
    normalized_query: normalizedQuery,
    extracted_sku: cleanText(input.extracted_sku || input.sku, 160),
    extracted_model: cleanText(input.extracted_model || input.model || input.model_key, 160),
    extracted_product_name: cleanText(input.extracted_product_name || input.product_name, 500),
    confidence: Math.max(Math.min(Number(input.confidence || 0) || 0, 1), 0),
    suggested_matches: Array.isArray(input.suggested_matches) ? input.suggested_matches.slice(0, 5) : [],
    evidence: input.evidence && typeof input.evidence === 'object' ? input.evidence : {}
  }
}

export async function recordUnmatchedProductCandidate(env, input = {}, actor = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const row = normalizeUnmatchedInput(input)
  if (!row.raw_text && !row.extracted_sku && !row.extracted_product_name) {
    return { ok: false, status: 400, error: 'unmatched_candidate_query_required' }
  }
  const hash = await hashText(jsonText({
    channel: row.channel,
    shop_id: row.shop_id,
    conversation_id: row.conversation_id,
    message_id: row.message_id,
    normalized_query: row.normalized_query,
    extracted_sku: row.extracted_sku,
    extracted_model: row.extracted_model,
    extracted_product_name: row.extracted_product_name
  }))
  const candidateId = cleanText(input.candidate_id, 120) || `unmatched_${hash.slice(0, 32)}`
  const existing = await env.DB.prepare(`
    SELECT *
    FROM unmatched_product_candidates
    WHERE candidate_hash = ? AND match_status = 'new'
    ORDER BY id DESC
    LIMIT 1
  `).bind(hash).first()
  const evidence = {
    ...row.evidence,
    actor_type: cleanText(actor.type || 'service', 40),
    actor_id: cleanText(actor.id || 'chat_product_context', 160)
  }
  if (existing) {
    await env.DB.prepare(`
      UPDATE unmatched_product_candidates
      SET confidence = ?, suggested_matches_json = ?, evidence_json = ?,
          updated_at = datetime('now', '+7 hours')
      WHERE id = ?
    `).bind(row.confidence, jsonText(row.suggested_matches, []), jsonText(evidence), existing.id).run()
    return { ok: true, action: 'updated', candidate: { ...existing, confidence: row.confidence } }
  }
  const result = await env.DB.prepare(`
    INSERT INTO unmatched_product_candidates
      (candidate_id, channel, shop_id, conversation_id, message_id, customer_id,
       raw_text, normalized_query, extracted_sku, extracted_model, extracted_product_name,
       candidate_hash, match_status, confidence, suggested_matches_json, evidence_json,
       created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    candidateId,
    row.channel,
    row.shop_id,
    row.conversation_id,
    row.message_id,
    row.customer_id,
    row.raw_text,
    row.normalized_query,
    row.extracted_sku,
    row.extracted_model,
    row.extracted_product_name,
    hash,
    row.confidence,
    jsonText(row.suggested_matches, []),
    jsonText(evidence)
  ).run()
  return {
    ok: true,
    action: 'inserted',
    candidate: {
      id: result?.meta?.last_row_id,
      candidate_id: candidateId,
      candidate_hash: hash,
      match_status: 'new'
    }
  }
}

function imageUrlFromValue(value) {
  if (!value) return ''
  if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) return value.trim()
  if (value && typeof value === 'object') {
    return imageUrlFromValue(value.url || value.image_url || value.imageUrl || value.source_url || value.thumbnail_url)
  }
  return ''
}

function evidenceImageUrls(evidence = {}) {
  const buckets = [
    evidence.customer_images,
    evidence.images,
    evidence.attachments,
    evidence.message_images,
    evidence.media
  ]
  const urls = []
  const seen = new Set()
  for (const bucket of buckets) {
    const items = Array.isArray(bucket) ? bucket : [bucket].filter(Boolean)
    for (const item of items) {
      const url = imageUrlFromValue(item)
      if (url && !seen.has(url)) {
        seen.add(url)
        urls.push(url)
      }
    }
  }
  return urls.slice(0, 8)
}

function candidateRow(row = {}) {
  const evidence = parseJson(row.evidence_json, {})
  const suggestedMatches = parseJson(row.suggested_matches_json, [])
  return {
    ...row,
    confidence: Number(row.confidence || 0),
    suggested_matches: Array.isArray(suggestedMatches) ? suggestedMatches : [],
    evidence,
    customer_image_urls: evidenceImageUrls(evidence)
  }
}

export async function listUnmatchedProductCandidates(env, filters = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const conds = []
  const params = []
  const status = cleanText(filters.status || 'new', 40).toLowerCase()
  if (status && status !== 'all') {
    conds.push('match_status = ?')
    params.push(status)
  }
  const channel = cleanText(filters.channel, 60).toLowerCase()
  if (channel) {
    conds.push('channel = ?')
    params.push(channel)
  }
  const shopId = cleanText(filters.shop_id || filters.shop, 160)
  if (shopId) {
    conds.push('shop_id = ?')
    params.push(shopId)
  }
  const query = cleanText(filters.q || filters.query, 300).toLowerCase()
  if (query) {
    conds.push(`(
      LOWER(raw_text) LIKE ?
      OR LOWER(extracted_sku) LIKE ?
      OR LOWER(extracted_model) LIKE ?
      OR LOWER(extracted_product_name) LIKE ?
      OR LOWER(conversation_id) LIKE ?
    )`)
    const like = `%${query}%`
    params.push(like, like, like, like, like)
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 100)
  const { results } = await env.DB.prepare(`
    SELECT id, candidate_id, channel, shop_id, conversation_id, message_id, customer_id,
           raw_text, extracted_sku, extracted_model, extracted_product_name,
           match_status, confidence, suggested_matches_json, evidence_json,
           resolved_product_key, resolved_sku, resolved_by, resolved_at, created_at, updated_at
    FROM unmatched_product_candidates
    ${where}
    ORDER BY datetime(COALESCE(NULLIF(updated_at, ''), created_at)) DESC, id DESC
    LIMIT ?
  `).bind(...params, limit).all()
  const candidates = (results || []).map(candidateRow)
  return {
    ok: true,
    candidates,
    summary: {
      count: candidates.length,
      status,
      channel,
      shop_id: shopId
    }
  }
}
