import {
  cleanText,
  newChatId,
  normalizeStringArray,
  nowIso,
  safeJsonParse,
  safeJsonStringify
} from './message-normalize.js'
import { ensureChatCoreTables, getConversationById, listMessagesByConversation } from './conversation-core.js'

const CANDIDATE_TYPES = new Set(['chat_learning', 'product_fact', 'policy_rule'])
const CANDIDATE_STATUSES = new Set(['pending_review', 'duplicate', 'rejected', 'applied_chat_learning', 'applied_product_core'])
const REVIEW_ACTIONS = new Set(['apply_chat_learning', 'apply_product_core', 'reject', 'mark_duplicate', 'requeue'])
const DEFAULT_PRODUCT_CORE_API_BASE = 'https://huyvan-worker-api.nghiemchihuy.workers.dev'

function memoryStore(env) {
  env.__CHAT_CORE_MEMORY = env.__CHAT_CORE_MEMORY || {}
  env.__CHAT_CORE_MEMORY.ai_suggestions = env.__CHAT_CORE_MEMORY.ai_suggestions || []
  env.__CHAT_CORE_MEMORY.ai_learning_candidates = env.__CHAT_CORE_MEMORY.ai_learning_candidates || []
  return env.__CHAT_CORE_MEMORY
}

async function ensureColumn(env, tableName, columnName, definition) {
  const info = await env.DB.prepare(`PRAGMA table_info(${tableName})`).all()
  if ((info.results || []).some(row => row.name === columnName)) return
  try {
    await env.DB.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`).run()
  } catch (error) {
    if (!/duplicate column name/i.test(String(error?.message || error))) throw error
  }
}

async function ensureAiLearningCandidateSchema(env) {
  await ensureChatCoreTables(env)
  if (!env?.DB || env.__CHAT_AI_LEARNING_CANDIDATE_SCHEMA_READY) return
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ai_learning_candidates (
      id TEXT PRIMARY KEY,
      candidate_type TEXT NOT NULL DEFAULT 'chat_learning',
      status TEXT NOT NULL DEFAULT 'pending_review',
      classifier_reason TEXT DEFAULT '',
      source TEXT DEFAULT '',
      channel TEXT DEFAULT '',
      shop_id TEXT DEFAULT '',
      suggestion_id TEXT DEFAULT '',
      conversation_id TEXT DEFAULT '',
      source_message_id TEXT DEFAULT '',
      approved_message_id TEXT DEFAULT '',
      question TEXT DEFAULT '',
      answer TEXT DEFAULT '',
      source_tags_json TEXT DEFAULT '[]',
      product_key TEXT DEFAULT '',
      sku TEXT DEFAULT '',
      model_key TEXT DEFAULT '',
      dedupe_key TEXT DEFAULT '',
      reviewed_at TEXT DEFAULT '',
      reviewed_by TEXT DEFAULT '',
      applied_target TEXT DEFAULT '',
      applied_ref TEXT DEFAULT '',
      created_at TEXT DEFAULT '',
      updated_at TEXT DEFAULT ''
    )
  `).run()
  const columns = [
    ['candidate_type', "TEXT NOT NULL DEFAULT 'chat_learning'"],
    ['status', "TEXT NOT NULL DEFAULT 'pending_review'"],
    ['classifier_reason', "TEXT DEFAULT ''"],
    ['source', "TEXT DEFAULT ''"],
    ['channel', "TEXT DEFAULT ''"],
    ['shop_id', "TEXT DEFAULT ''"],
    ['suggestion_id', "TEXT DEFAULT ''"],
    ['conversation_id', "TEXT DEFAULT ''"],
    ['source_message_id', "TEXT DEFAULT ''"],
    ['approved_message_id', "TEXT DEFAULT ''"],
    ['question', "TEXT DEFAULT ''"],
    ['answer', "TEXT DEFAULT ''"],
    ['source_tags_json', "TEXT DEFAULT '[]'"],
    ['product_key', "TEXT DEFAULT ''"],
    ['sku', "TEXT DEFAULT ''"],
    ['model_key', "TEXT DEFAULT ''"],
    ['dedupe_key', "TEXT DEFAULT ''"],
    ['reviewed_at', "TEXT DEFAULT ''"],
    ['reviewed_by', "TEXT DEFAULT ''"],
    ['applied_target', "TEXT DEFAULT ''"],
    ['applied_ref', "TEXT DEFAULT ''"],
    ['created_at', "TEXT DEFAULT ''"],
    ['updated_at', "TEXT DEFAULT ''"]
  ]
  for (const [name, definition] of columns) await ensureColumn(env, 'ai_learning_candidates', name, definition)
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_ai_learning_candidates_status ON ai_learning_candidates(status, updated_at DESC)').run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_ai_learning_candidates_type ON ai_learning_candidates(candidate_type, updated_at DESC)').run()
  await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_learning_candidates_dedupe ON ai_learning_candidates(dedupe_key) WHERE dedupe_key <> ''").run().catch(() => null)
  env.__CHAT_AI_LEARNING_CANDIDATE_SCHEMA_READY = true
}

function normalizeCandidateType(value = 'chat_learning') {
  const type = cleanText(value).toLowerCase()
  return CANDIDATE_TYPES.has(type) ? type : 'chat_learning'
}

function normalizeCandidateStatus(value = 'pending_review') {
  const status = cleanText(value).toLowerCase()
  return CANDIDATE_STATUSES.has(status) ? status : 'pending_review'
}

function normalizeReviewAction(value = '') {
  const action = cleanText(value).toLowerCase()
  return REVIEW_ACTIONS.has(action) ? action : ''
}

function normalizeTags(value = []) {
  return [...new Set(normalizeStringArray(value))]
}

function entryFromStorage(row = {}) {
  return {
    ...row,
    candidate_type: normalizeCandidateType(row.candidate_type),
    status: normalizeCandidateStatus(row.status),
    source_tags: normalizeTags(row.source_tags)
  }
}

function normalizeDedupeText(value = '') {
  return cleanText(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ')
}

function noAccent(value = '') {
  return normalizeDedupeText(value).replace(/đ/g, 'd')
}

function productCoreApiBase(env = {}) {
  return cleanText(env.SHOP_CORE_API_BASE || env.CORE_API_BASE || env.SHOPHUYVAN_CORE_API_BASE || DEFAULT_PRODUCT_CORE_API_BASE).replace(/\/+$/, '')
}

function productCoreToken(env = {}) {
  return cleanText(
    env.CHAT_PRODUCT_CORE_API_TOKEN ||
    env.PRODUCT_CORE_API_TOKEN ||
    env.PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN ||
    env.IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN
  )
}

function productCoreHeaders(env = {}) {
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-SHV-Actor': 'chat_learning_candidate'
  }
  const token = productCoreToken(env)
  if (token) headers['X-Product-Core-Token'] = token
  return headers
}

function cleanFactItem(value = '') {
  return cleanText(value, 200)
    .replace(/^(?:la|là|co|có|ban|bán|kem|kèm|voi|với|theo|gom|gồm|bao gom|bao gồm)\s+/i, '')
    .replace(/\s+(?:a|ạ|ah|nhe|nhé|nha|ạ\.?)$/i, '')
    .replace(/[.?!,:;]+$/g, '')
    .trim()
}

function uniqueFactItems(values = [], limit = 12) {
  const seen = new Set()
  const output = []
  for (const value of values) {
    const item = cleanFactItem(value)
    const key = noAccent(item)
    if (!item || !key || seen.has(key)) continue
    seen.add(key)
    output.push(item)
    if (output.length >= limit) break
  }
  return output
}

function extractQuestionReferencedItem(question = '') {
  const source = cleanText(question, 500)
  const patterns = [
    /(?:^|[\s:;,.!?-])(?:kem|kèm|voi|với)\s+(.+?)(?:\s+(?:khong|không|ko)\s*|[?.!,]|$)/i,
    /(?:^|[\s:;,.!?-])(?:co|có|ban|bán)\s+(?:kem|kèm)\s+(.+?)(?:\s+(?:khong|không|ko)\s*|[?.!,]|$)/i
  ]
  for (const pattern of patterns) {
    const match = source.match(pattern)
    if (match?.[1]) {
      const item = cleanFactItem(match[1])
      if (item) return item
    }
  }
  return ''
}

function parseAnswerFactLists(answer = '') {
  const source = cleanText(answer, 1000)
  const includeMatches = [
    ...source.matchAll(/(?:^|[\s:;,.!?-])(gom|gồm|bao gom|bao gồm|kem|kèm)\s*[:\-]?\s*([^.!?]+)/gi)
  ]
  const excludeMatches = [
    ...source.matchAll(/(?:^|[\s:;,.!?-])(khong kem|không kèm|khong bao gom|không bao gồm|khong co|không có)\s*[:\-]?\s*([^.!?]+)/gi)
  ]
  const splitItems = value => value.split(/\s*(?:,|;|\+|\/| và | va )\s*/gi)
  const isNegativeIncludeMatch = match => {
    const keyword = noAccent(match?.[1] || '')
    if (!keyword) return false
    const before = noAccent(source.slice(Math.max(0, (match?.index || 0) - 16), match?.index || 0))
    return /\bkhong\s*$/.test(before)
  }
  return {
    included_items: uniqueFactItems(includeMatches.filter(match => !isNegativeIncludeMatch(match)).flatMap(match => splitItems(match[2] || ''))),
    excluded_items: uniqueFactItems(excludeMatches.flatMap(match => splitItems(match[2] || '')))
  }
}

function buildBundleFactCandidate(current = {}) {
  const question = cleanText(current.question, 1000)
  const answer = cleanText(current.answer, 1000)
  const answerAscii = noAccent(answer)
  const questionItem = extractQuestionReferencedItem(question)
  const parsedLists = parseAnswerFactLists(answer)
  const includedItems = [...parsedLists.included_items]
  const excludedItems = [...parsedLists.excluded_items]
  const negativeAnswer = /\b(khong kem|khong bao gom|khong co|khong ban kem)\b/.test(answerAscii)
  const positiveAnswer = /\b(co kem|co ban kem|kem theo|bao gom|gom|co bong|co remote|co pin)\b/.test(answerAscii)

  if (questionItem) {
    if (negativeAnswer) excludedItems.unshift(questionItem)
    else if (positiveAnswer) includedItems.unshift(questionItem)
  }

  const facts = {
    fact_type: 'bundle_contents',
    included_items: uniqueFactItems(includedItems),
    excluded_items: uniqueFactItems(excludedItems),
    operator_note: cleanText(
      `Nguon chat da duyet. Cau hoi: ${question}. Cau tra loi: ${answer}.`,
      1200
    )
  }
  const structured = facts.included_items.length || facts.excluded_items.length
  if (!structured) {
    return {
      ok: false,
      error: 'product_fact_not_structured_enough',
      message: 'Chua tach duoc fact combo co kem/khong kem tu cau hoi va cau tra loi da duyet.'
    }
  }
  return { ok: true, facts }
}

async function postProductCoreKnowledge(env, payload = {}) {
  const token = productCoreToken(env)
  if (!token) {
    return {
      ok: false,
      error: 'product_core_auth_missing',
      message: 'Chat Worker chua co token de ghi fact sang Product Core.'
    }
  }
  const fetcher = env.CORE_FETCH || fetch
  let response
  let data = {}
  try {
    response = await fetcher(`${productCoreApiBase(env)}/api/product-core/knowledge`, {
      method: 'POST',
      headers: productCoreHeaders(env),
      body: JSON.stringify(payload),
      cf: { cacheTtl: 0, cacheEverything: false }
    })
    data = await response.json().catch(() => ({}))
  } catch (error) {
    return {
      ok: false,
      error: 'product_core_fetch_failed',
      message: cleanText(error?.message || error)
    }
  }
  if (!response.ok || data.ok === false) {
    return {
      ok: false,
      error: cleanText(data.error || data.error_code || `product_core_http_${response.status}`),
      message: cleanText(data.message || data.error_message)
    }
  }
  return { ok: true, knowledge: data.knowledge || null }
}

async function applyProductFactToCore(env, current = {}, reviewedBy = 'operator', stamp = nowIso()) {
  if (!cleanText(current.sku) || !cleanText(current.model_key)) {
    return {
      ok: false,
      error: 'product_fact_target_missing',
      message: 'Fact san pham dang thieu SKU hoac model_key de ghi vao Product Core.'
    }
  }
  const bundleFact = buildBundleFactCandidate(current)
  if (!bundleFact.ok) return bundleFact
  return postProductCoreKnowledge(env, {
    product_key: cleanText(current.product_key),
    sku: cleanText(current.sku),
    model_key: cleanText(current.model_key),
    locale: 'vi-VN',
    knowledge_type: 'bundle_contents',
    title: `Fact combo ${cleanText(current.sku) || cleanText(current.product_key)}`,
    summary: cleanText(
      `Fact combo tao tu Chat da duyet cho ${cleanText(current.sku) || cleanText(current.product_key)}.`,
      500
    ),
    content_json: bundleFact.facts,
    created_by: `chat_learning_candidate:${reviewedBy}`,
    source_chat_candidate_id: cleanText(current.id),
    source_question: cleanText(current.question, 1000),
    source_answer: cleanText(current.answer, 1000),
    source_approved_at: stamp
  })
}

async function buildCandidateDedupeKey(row = {}) {
  const source = [
    normalizeDedupeText(row.candidate_type),
    normalizeDedupeText(row.channel),
    normalizeDedupeText(row.shop_id),
    normalizeDedupeText(row.sku || row.product_key),
    normalizeDedupeText(row.question),
    normalizeDedupeText(row.answer)
  ].join('|')
  try {
    const bytes = new TextEncoder().encode(source)
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    return source.slice(0, 500)
  }
}

function classifyCandidate(promptContext = {}) {
  const answerMode = cleanText(promptContext.answer_mode)
  const matchedProduct = promptContext.matched_product || {}
  const riskFlags = normalizeTags(promptContext.context_risk_flags)
  if (answerMode === 'product_core_fact' || cleanText(matchedProduct.sku) || cleanText(matchedProduct.product_key)) {
    return { candidate_type: 'product_fact', classifier_reason: 'product_core_fact_answer' }
  }
  if (riskFlags.length) {
    return { candidate_type: 'policy_rule', classifier_reason: 'risk_flagged_answer' }
  }
  return { candidate_type: 'chat_learning', classifier_reason: 'approved_reply_pattern' }
}

async function getSuggestionRow(env, suggestionId) {
  const target = cleanText(suggestionId)
  if (!target) return null
  if (!env?.DB) return memoryStore(env).ai_suggestions.find(item => item.id === target) || null
  return env.DB.prepare('SELECT * FROM ai_suggestions WHERE id = ?').bind(target).first()
}

async function findDuplicateCandidate(env, dedupeKey) {
  if (!dedupeKey) return null
  if (!env?.DB) {
    const row = memoryStore(env).ai_learning_candidates.find(item => cleanText(item.dedupe_key) === dedupeKey)
    return row ? entryFromStorage(row) : null
  }
  const row = await env.DB.prepare('SELECT * FROM ai_learning_candidates WHERE dedupe_key = ? LIMIT 1').bind(dedupeKey).first()
  return row ? entryFromStorage({ ...row, source_tags: safeJsonParse(row.source_tags_json, []) }) : null
}

async function persistCandidate(env, row) {
  if (!env?.DB) {
    const store = memoryStore(env)
    const index = store.ai_learning_candidates.findIndex(item => item.id === row.id)
    if (index >= 0) store.ai_learning_candidates[index] = { ...store.ai_learning_candidates[index], ...row }
    else store.ai_learning_candidates.push(row)
    return
  }
  await env.DB.prepare(`
    INSERT INTO ai_learning_candidates
      (id, candidate_type, status, classifier_reason, source, channel, shop_id,
       suggestion_id, conversation_id, source_message_id, approved_message_id,
       question, answer, source_tags_json, product_key, sku, model_key,
       dedupe_key, reviewed_at, reviewed_by, applied_target, applied_ref,
       created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      candidate_type = excluded.candidate_type,
      status = excluded.status,
      classifier_reason = excluded.classifier_reason,
      source = excluded.source,
      channel = excluded.channel,
      shop_id = excluded.shop_id,
      suggestion_id = excluded.suggestion_id,
      conversation_id = excluded.conversation_id,
      source_message_id = excluded.source_message_id,
      approved_message_id = excluded.approved_message_id,
      question = excluded.question,
      answer = excluded.answer,
      source_tags_json = excluded.source_tags_json,
      product_key = excluded.product_key,
      sku = excluded.sku,
      model_key = excluded.model_key,
      dedupe_key = excluded.dedupe_key,
      reviewed_at = excluded.reviewed_at,
      reviewed_by = excluded.reviewed_by,
      applied_target = excluded.applied_target,
      applied_ref = excluded.applied_ref,
      updated_at = excluded.updated_at
  `).bind(
    row.id,
    row.candidate_type,
    row.status,
    row.classifier_reason,
    row.source,
    row.channel,
    row.shop_id,
    row.suggestion_id,
    row.conversation_id,
    row.source_message_id,
    row.approved_message_id,
    row.question,
    row.answer,
    safeJsonStringify(row.source_tags, '[]'),
    row.product_key,
    row.sku,
    row.model_key,
    row.dedupe_key,
    row.reviewed_at,
    row.reviewed_by,
    row.applied_target,
    row.applied_ref,
    row.created_at,
    row.updated_at
  ).run()
}

async function getCandidateById(env, candidateId) {
  const target = cleanText(candidateId)
  if (!target) return null
  if (!env?.DB) {
    const row = memoryStore(env).ai_learning_candidates.find(item => item.id === target)
    return row ? entryFromStorage(row) : null
  }
  const row = await env.DB.prepare('SELECT * FROM ai_learning_candidates WHERE id = ? LIMIT 1').bind(target).first()
  return row ? entryFromStorage({ ...row, source_tags: safeJsonParse(row.source_tags_json, []) }) : null
}

export async function queueLearningCandidateFromSuggestion(env, input = {}) {
  await ensureAiLearningCandidateSchema(env)
  const suggestion = input.suggestion || await getSuggestionRow(env, input.suggestion_id)
  if (!suggestion) return { ok: false, error: 'suggestion_not_found' }
  const conversation = await getConversationById(env, suggestion.conversation_id).catch(() => null)
  const messages = suggestion.conversation_id
    ? await listMessagesByConversation(env, suggestion.conversation_id, { limit: 30 }).catch(() => [])
    : []
  const sourceCustomer = messages.find(item => item.id === suggestion.message_id && item.sender_type === 'customer')
  const approvedMessageId = cleanText(input.approved_message_id)
  const approvedMessage = messages.find(item =>
    item.id === approvedMessageId &&
    item.sender_type === 'shop' &&
    ['sent', 'synced'].includes(cleanText(item.status).toLowerCase())
  )
  if (!sourceCustomer || !approvedMessage) {
    return {
      ok: false,
      error: !sourceCustomer ? 'source_customer_message_not_found' : 'approved_message_sent_required'
    }
  }
  const promptContext = safeJsonParse(suggestion.prompt_context, {})
  const matchedProduct = promptContext.matched_product || {}
  const classified = classifyCandidate(promptContext)
  const stamp = nowIso()
  const candidate = {
    id: newChatId('learn_candidate'),
    candidate_type: classified.candidate_type,
    status: 'pending_review',
    classifier_reason: classified.classifier_reason,
    source: 'feedback_loop',
    channel: cleanText(input.channel || conversation?.channel),
    shop_id: cleanText(input.shop_id || conversation?.shop_id),
    suggestion_id: cleanText(suggestion.id),
    conversation_id: cleanText(suggestion.conversation_id),
    source_message_id: cleanText(suggestion.message_id),
    approved_message_id: approvedMessageId,
    question: cleanText(sourceCustomer.text),
    answer: cleanText(approvedMessage.text || input.approved_answer),
    source_tags: normalizeTags(promptContext.agent_source_labels).length ? normalizeTags(promptContext.agent_source_labels) : ['Câu trả lời đã duyệt'],
    product_key: cleanText(matchedProduct.product_key),
    sku: cleanText(matchedProduct.sku),
    model_key: cleanText(matchedProduct.model_key),
    dedupe_key: '',
    reviewed_at: '',
    reviewed_by: '',
    applied_target: '',
    applied_ref: '',
    created_at: stamp,
    updated_at: stamp
  }
  candidate.dedupe_key = await buildCandidateDedupeKey(candidate)
  const duplicate = await findDuplicateCandidate(env, candidate.dedupe_key)
  if (duplicate) return { ok: true, candidate: duplicate, deduplicated: true }
  await persistCandidate(env, candidate)
  return { ok: true, candidate, deduplicated: false }
}

export async function listLearningCandidates(env, filters = {}) {
  await ensureAiLearningCandidateSchema(env)
  const status = cleanText(filters.status) ? normalizeCandidateStatus(filters.status) : ''
  const candidateType = cleanText(filters.candidate_type) ? normalizeCandidateType(filters.candidate_type) : ''
  const channel = cleanText(filters.channel)
  const shopId = cleanText(filters.shop_id)
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 500)
  if (!env?.DB) {
    return memoryStore(env).ai_learning_candidates
      .map(entryFromStorage)
      .filter(item => (!status || item.status === status) && (!candidateType || item.candidate_type === candidateType))
      .filter(item => (!channel || item.channel === channel) && (!shopId || item.shop_id === shopId))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .slice(0, limit)
  }
  const clauses = []
  const binds = []
  if (status) {
    clauses.push('status = ?')
    binds.push(status)
  }
  if (candidateType) {
    clauses.push('candidate_type = ?')
    binds.push(candidateType)
  }
  if (channel) {
    clauses.push('channel = ?')
    binds.push(channel)
  }
  if (shopId) {
    clauses.push('shop_id = ?')
    binds.push(shopId)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const result = await env.DB.prepare(`
    SELECT * FROM ai_learning_candidates
    ${where}
    ORDER BY updated_at DESC, created_at DESC
    LIMIT ?
  `).bind(...binds, limit).all()
  return (result.results || []).map(row => entryFromStorage({ ...row, source_tags: safeJsonParse(row.source_tags_json, []) }))
}

export async function reviewLearningCandidate(env, input = {}) {
  await ensureAiLearningCandidateSchema(env)
  const candidateId = cleanText(input.id || input.candidate_id)
  const action = normalizeReviewAction(input.action)
  const reviewedBy = cleanText(input.reviewed_by || input.actor || 'operator')
  if (!candidateId || !action) return { ok: false, error: 'candidate_and_action_required' }

  const current = await getCandidateById(env, candidateId)
  if (!current) return { ok: false, error: 'candidate_not_found' }

  const stamp = nowIso()
  let next = {
    ...current,
    updated_at: stamp
  }
  let auditPayload = {
    action: '',
    source: 'learning_candidate_review',
    actor: reviewedBy,
    channel: current.channel,
    shop_id: current.shop_id,
    suggestion_id: current.suggestion_id,
    conversation_id: current.conversation_id,
    source_message_id: current.source_message_id,
    question_preview: current.question,
    answer_preview: current.answer
  }

  if (action === 'apply_chat_learning') {
    if (current.candidate_type !== 'chat_learning') {
      return { ok: false, error: 'candidate_apply_not_supported' }
    }
    if (current.status === 'applied_chat_learning') {
      return { ok: true, candidate: current, knowledge: { id: current.applied_ref || '' }, deduplicated: false, already_applied: true }
    }
    const { saveKnowledgeEntry } = await import('./ai-knowledge-core.js')
    const knowledgeResult = await saveKnowledgeEntry(env, {
      question: current.question,
      answer: current.answer,
      channel: current.channel,
      shop_id: current.shop_id,
      source: 'feedback_loop',
      approved_by: reviewedBy,
      approved_at: stamp,
      suggestion_id: current.suggestion_id,
      conversation_id: current.conversation_id,
      source_message_id: current.approved_message_id || current.source_message_id,
      intent: 'chat_learning',
      source_tags: normalizeTags([...(current.source_tags || []), 'Từ hàng chờ AI']),
      _audit_action: 'learning_candidate_applied'
    })
    if (!knowledgeResult?.ok) {
      return { ok: false, error: knowledgeResult?.error || 'knowledge_apply_failed', message: knowledgeResult?.message || '' }
    }
    next = {
      ...next,
      status: 'applied_chat_learning',
      reviewed_at: stamp,
      reviewed_by: reviewedBy,
      applied_target: 'ai_knowledge_base',
      applied_ref: cleanText(knowledgeResult.entry?.id)
    }
    await persistCandidate(env, next)
    return {
      ok: true,
      candidate: entryFromStorage(next),
      knowledge: knowledgeResult.entry || null,
      deduplicated: knowledgeResult.deduplicated === true
    }
  }

  if (action === 'apply_product_core') {
    if (current.candidate_type !== 'product_fact') {
      return { ok: false, error: 'candidate_apply_not_supported' }
    }
    if (current.status === 'applied_product_core') {
      return {
        ok: true,
        candidate: current,
        knowledge: { id: current.applied_ref || '' },
        deduplicated: false,
        already_applied: true
      }
    }
    const productCoreResult = await applyProductFactToCore(env, current, reviewedBy, stamp)
    if (!productCoreResult?.ok) {
      return {
        ok: false,
        error: productCoreResult?.error || 'product_core_apply_failed',
        message: productCoreResult?.message || ''
      }
    }
    next = {
      ...next,
      status: 'applied_product_core',
      reviewed_at: stamp,
      reviewed_by: reviewedBy,
      applied_target: 'product_core_knowledge',
      applied_ref: cleanText(productCoreResult.knowledge?.id)
    }
    await persistCandidate(env, next)
    const { recordLearningAudit } = await import('./ai-knowledge-core.js')
    await recordLearningAudit(env, {
      ...auditPayload,
      knowledge_id: cleanText(productCoreResult.knowledge?.id),
      action: 'learning_candidate_applied_product_core'
    })
    return {
      ok: true,
      candidate: entryFromStorage(next),
      knowledge: productCoreResult.knowledge || null,
      deduplicated: false
    }
  }

  if (action === 'reject') {
    next = {
      ...next,
      status: 'rejected',
      reviewed_at: stamp,
      reviewed_by: reviewedBy
    }
    auditPayload.action = 'learning_candidate_rejected'
  } else if (action === 'mark_duplicate') {
    next = {
      ...next,
      status: 'duplicate',
      reviewed_at: stamp,
      reviewed_by: reviewedBy
    }
    auditPayload.action = 'learning_candidate_marked_duplicate'
  } else if (action === 'requeue') {
    next = {
      ...next,
      status: 'pending_review',
      reviewed_at: '',
      reviewed_by: '',
      applied_target: '',
      applied_ref: ''
    }
    auditPayload.action = 'learning_candidate_requeued'
  } else {
    return { ok: false, error: 'candidate_action_not_supported' }
  }

  await persistCandidate(env, next)
  const { recordLearningAudit } = await import('./ai-knowledge-core.js')
  await recordLearningAudit(env, auditPayload)
  return { ok: true, candidate: entryFromStorage(next) }
}
