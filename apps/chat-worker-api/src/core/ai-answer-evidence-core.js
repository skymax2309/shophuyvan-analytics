import { cleanText, newChatId, nowIso, safeJsonStringify } from './message-normalize.js'

function memoryStore(env) {
  env.__CHAT_CORE_MEMORY = env.__CHAT_CORE_MEMORY || {}
  env.__CHAT_CORE_MEMORY.ai_answer_evidence = env.__CHAT_CORE_MEMORY.ai_answer_evidence || []
  return env.__CHAT_CORE_MEMORY.ai_answer_evidence
}

async function hashText(value = '') {
  const bytes = new TextEncoder().encode(String(value || ''))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function ensureAiAnswerEvidenceSchema(env) {
  if (!env?.DB || env.__CHAT_AI_ANSWER_EVIDENCE_READY) return
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ai_answer_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_id TEXT NOT NULL,
      channel TEXT DEFAULT '',
      shop_id TEXT DEFAULT '',
      conversation_id TEXT DEFAULT '',
      message_id TEXT DEFAULT '',
      suggestion_id TEXT DEFAULT '',
      answer_id TEXT DEFAULT '',
      primary_product_key TEXT DEFAULT '',
      primary_sku TEXT DEFAULT '',
      product_keys_json TEXT NOT NULL DEFAULT '[]',
      product_knowledge_ids_json TEXT NOT NULL DEFAULT '[]',
      unmatched_candidate_ids_json TEXT NOT NULL DEFAULT '[]',
      customer_question TEXT DEFAULT '',
      answer_text_hash TEXT DEFAULT '',
      evidence_snapshot_json TEXT NOT NULL DEFAULT '{}',
      policy_snapshot_json TEXT NOT NULL DEFAULT '{}',
      risk_flags_json TEXT NOT NULL DEFAULT '[]',
      context_warnings_json TEXT NOT NULL DEFAULT '[]',
      generated_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
      UNIQUE(evidence_id)
    )
  `).run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_ai_answer_evidence_conversation ON ai_answer_evidence(channel, shop_id, conversation_id, created_at)').run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_ai_answer_evidence_suggestion ON ai_answer_evidence(suggestion_id, created_at)').run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_ai_answer_evidence_product ON ai_answer_evidence(primary_product_key, primary_sku, created_at)').run()
  env.__CHAT_AI_ANSWER_EVIDENCE_READY = true
}

function uniqueValues(values = []) {
  return [...new Set(values.map(value => cleanText(value)).filter(Boolean))]
}

export async function saveAiAnswerEvidence(env, input = {}) {
  await ensureAiAnswerEvidenceSchema(env)
  const productContext = input.product_context || {}
  const match = productContext.match?.matched ? productContext.match : {}
  const knowledgeIds = uniqueValues((productContext.approved_knowledge || []).map(item => item.id))
  const unmatchedIds = uniqueValues([
    productContext.unmatched_candidate?.candidate_id,
    productContext.unmatched_candidate?.id
  ])
  const productKeys = uniqueValues([
    match.product_key,
    match.sku && match.model_key ? `${match.sku}::${match.model_key}` : ''
  ])
  const row = {
    evidence_id: cleanText(input.evidence_id) || newChatId('evidence'),
    channel: cleanText(input.channel || productContext.input_snapshot?.channel),
    shop_id: cleanText(input.shop_id || productContext.input_snapshot?.shop_id),
    conversation_id: cleanText(input.conversation_id || productContext.input_snapshot?.conversation_id),
    message_id: cleanText(input.message_id || productContext.input_snapshot?.message_id),
    suggestion_id: cleanText(input.suggestion_id),
    answer_id: cleanText(input.answer_id),
    primary_product_key: cleanText(match.product_key),
    primary_sku: cleanText(match.sku),
    product_keys: productKeys,
    product_knowledge_ids: knowledgeIds,
    unmatched_candidate_ids: unmatchedIds,
    customer_question: cleanText(input.customer_question || productContext.input_snapshot?.text).slice(0, 6000),
    answer_text_hash: await hashText(cleanText(input.answer_text)),
    evidence_snapshot: {
      answer_mode: cleanText(productContext.answer_mode),
      match: productContext.match || {},
      visual_dna: productContext.visual_dna || null,
      approved_knowledge: productContext.approved_knowledge || [],
      approved_verbatim: productContext.approved_verbatim || [],
      approved_diagrams: productContext.approved_diagrams || [],
      candidates: productContext.candidates || [],
      input_snapshot: productContext.input_snapshot || {},
      ai_context: input.ai_context || {}
    },
    policy_snapshot: input.policy || {},
    risk_flags: uniqueValues([
      ...(productContext.risk_flags || []),
      ...(input.risk_flags || [])
    ]),
    context_warnings: uniqueValues([
      ...(productContext.warnings || []),
      ...(input.context_warnings || [])
    ]),
    generated_by: cleanText(input.generated_by || 'chat_ai_suggest_only'),
    created_at: nowIso()
  }
  if (!env?.DB) {
    memoryStore(env).push(row)
    return { ok: true, evidence: row }
  }
  await env.DB.prepare(`
    INSERT INTO ai_answer_evidence
      (evidence_id, channel, shop_id, conversation_id, message_id, suggestion_id,
       answer_id, primary_product_key, primary_sku, product_keys_json,
       product_knowledge_ids_json, unmatched_candidate_ids_json, customer_question,
       answer_text_hash, evidence_snapshot_json, policy_snapshot_json, risk_flags_json,
       context_warnings_json, generated_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    row.evidence_id,
    row.channel,
    row.shop_id,
    row.conversation_id,
    row.message_id,
    row.suggestion_id,
    row.answer_id,
    row.primary_product_key,
    row.primary_sku,
    safeJsonStringify(row.product_keys, '[]'),
    safeJsonStringify(row.product_knowledge_ids, '[]'),
    safeJsonStringify(row.unmatched_candidate_ids, '[]'),
    row.customer_question,
    row.answer_text_hash,
    safeJsonStringify(row.evidence_snapshot, '{}'),
    safeJsonStringify(row.policy_snapshot, '{}'),
    safeJsonStringify(row.risk_flags, '[]'),
    safeJsonStringify(row.context_warnings, '[]'),
    row.generated_by,
    row.created_at
  ).run()
  return { ok: true, evidence: row }
}
