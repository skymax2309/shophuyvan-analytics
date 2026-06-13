import {
  cleanText,
  newChatId,
  normalizeAttachments,
  normalizeChannel
} from './message-normalize.js'
import { getConversationById, listMessagesByConversation } from './conversation-core.js'

const DEFAULT_CORE_API_BASE = 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
const CORE_TIMEOUT_MS = 5000
const DEFAULT_MATCH_THRESHOLD = 0.72
const SKU_PATTERN = /\b(?=[A-Z0-9._+-]*\d)[A-Z0-9][A-Z0-9._+-]{3,48}\b/gi

function coreApiBase(env = {}) {
  return cleanText(env.SHOP_CORE_API_BASE || env.CORE_API_BASE || env.SHOPHUYVAN_CORE_API_BASE || DEFAULT_CORE_API_BASE).replace(/\/+$/, '')
}

function noAccent(value = '') {
  return cleanText(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
}

function uniqueTexts(values = [], limit = 6) {
  const seen = new Set()
  const output = []
  for (const value of values) {
    const text = cleanText(value)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    output.push(text)
    if (output.length >= limit) break
  }
  return output
}

function tokenSet(value = '') {
  return new Set(noAccent(value).split(/[^a-z0-9]+/).filter(token => token.length >= 2))
}

function overlapScore(query, candidate) {
  const queryTokens = tokenSet(query)
  const candidateTokens = tokenSet(candidate)
  if (!queryTokens.size || !candidateTokens.size) return 0
  let hits = 0
  for (const token of queryTokens) {
    if (candidateTokens.has(token)) hits += 1
  }
  return hits / queryTokens.size
}

function productCoreToken(env = {}) {
  return cleanText(
    env.CHAT_PRODUCT_CORE_API_TOKEN ||
    env.PRODUCT_CORE_API_TOKEN ||
    env.PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN ||
    env.IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN
  )
}

function productCoreHeaders(env = {}, input = {}) {
  const headers = { Accept: 'application/json' }
  const forwarded = cleanText(input.authorization_header || input.authorization)
  const forwardedApiKey = cleanText(input.product_core_api_key || input.x_api_key)
  if (forwarded) headers.Authorization = forwarded
  else if (forwardedApiKey) headers['X-Product-Core-Token'] = forwardedApiKey
  else if (productCoreToken(env)) headers['X-Product-Core-Token'] = productCoreToken(env)
  headers['X-SHV-Actor'] = 'chat_product_context'
  return headers
}

async function fetchJson(env, path, options = {}) {
  const fetcher = env.CORE_FETCH || fetch
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort('product_context_timeout'), CORE_TIMEOUT_MS)
  try {
    const response = await fetcher(`${coreApiBase(env)}${path}`, {
      method: options.method || 'GET',
      headers: options.headers || { Accept: 'application/json' },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      cf: { cacheTtl: 0, cacheEverything: false }
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data.ok === false) {
      return {
        ok: false,
        status: response.status,
        error: cleanText(data.error || data.error_code || `core_http_${response.status}`),
        message: cleanText(data.message || data.error_message)
      }
    }
    return { ok: true, status: response.status, data }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error?.name === 'AbortError' ? 'product_context_timeout' : 'product_context_fetch_failed',
      message: cleanText(error?.message || error)
    }
  } finally {
    clearTimeout(timeout)
  }
}

function customerText(messages = [], input = {}) {
  return cleanText(
    input.text ||
    input.message ||
    input.question ||
    [...messages].reverse().find(item => item.sender_type === 'customer')?.text
  )
}

function customerImages(messages = [], input = {}) {
  const direct = [
    ...(Array.isArray(input.images) ? input.images : []),
    ...(Array.isArray(input.customer_images) ? input.customer_images : []),
    ...(Array.isArray(input.attachments) ? input.attachments : [])
  ].map(item => typeof item === 'string' ? { type: 'image', url: item } : item)
  const latestAttachments = [...messages].reverse().find(item => item.sender_type === 'customer')?.attachments || []
  return normalizeAttachments([...direct, ...latestAttachments])
    .filter(item => item.type === 'image' || item.mime_type.startsWith('image/') || item.thumbnail_url)
    .slice(0, 6)
}

function queryCandidates(text, input = {}) {
  const skuMatches = cleanText(text).match(SKU_PATTERN) || []
  return uniqueTexts([
    input.sku,
    input.product_sku,
    input.model,
    input.model_key,
    input.product_name,
    ...skuMatches,
    text
  ])
}

function safeProduct(product = {}) {
  return {
    product_key: cleanText(product.product_key),
    sku: cleanText(product.sku || product.platform_sku || product.internal_sku),
    model_key: cleanText(product.model_key || product.model_id || product.platform_variation_id || product.variation_name),
    name: cleanText(product.name || product.product_name),
    variation_name: cleanText(product.variation_name || product.model_name),
    platform: cleanText(product.platform),
    shop_id: cleanText(product.shop_id || product.shop),
    source: cleanText(product.source),
    source_confidence: cleanText(product.confidence)
  }
}

function confidenceFor(product, query, fullText) {
  const sku = noAccent(product.sku)
  const model = noAccent(product.model_key || product.variation_name)
  const queryText = noAccent(query)
  const source = noAccent(product.source_confidence)
  if (sku && queryText === sku) return 0.99
  if (sku && noAccent(fullText).includes(sku)) return model && noAccent(fullText).includes(model) ? 0.98 : 0.94
  const overlap = overlapScore(query, [product.sku, product.model_key, product.name, product.variation_name].filter(Boolean).join(' '))
  const sourceBoost = /confirmed|verified|core/.test(source) ? 0.08 : 0
  return Math.min(0.92, 0.45 + overlap * 0.4 + sourceBoost)
}

async function loadProductCandidates(env, input, conversation, text) {
  const queries = queryCandidates(text, input)
  const candidates = []
  for (const query of queries) {
    if (SKU_PATTERN.test(query)) {
      SKU_PATTERN.lastIndex = 0
      const exact = await fetchJson(env, `/api/core/products/by-sku/${encodeURIComponent(query)}`)
      if (exact.ok && exact.data?.product) candidates.push({ product: safeProduct(exact.data.product), query })
    }
    SKU_PATTERN.lastIndex = 0
    const params = new URLSearchParams({ q: query, limit: '5' })
    params.set('platform', normalizeChannel(conversation?.channel || input.channel || 'internal'))
    if (conversation?.shop_id || input.shop_id) params.set('shop_id', conversation?.shop_id || input.shop_id)
    const searched = await fetchJson(env, `/api/core/products/search?${params.toString()}`)
    if (searched.ok) {
      for (const product of searched.data?.products || []) candidates.push({ product: safeProduct(product), query })
    }
  }
  const deduped = new Map()
  for (const candidate of candidates) {
    const key = [candidate.product.sku, candidate.product.model_key, candidate.product.shop_id].join('|')
    const confidence = confidenceFor(candidate.product, candidate.query, text)
    if (!key.trim() || (deduped.has(key) && deduped.get(key).confidence >= confidence)) continue
    deduped.set(key, { ...candidate.product, confidence })
  }
  return [...deduped.values()].sort((a, b) => b.confidence - a.confidence).slice(0, 5)
}

function technicalQuestion(text = '') {
  return /\b(dau dien|dau noi|dau day|noi day|so do|day dien|day nguon|nguon dien|220v|110v|lap dat|cuc am|cuc duong|relay|ro le|cong tac|mach dien)\b/i.test(noAccent(text))
}

function knowledgeRows(data = {}) {
  return (Array.isArray(data.knowledge) ? data.knowledge : [])
    .filter(item => cleanText(item.approval_status).toLowerCase() === 'approved')
    .map(item => ({
      id: Number(item.id),
      product_key: cleanText(item.product_key),
      sku: cleanText(item.sku),
      model_key: cleanText(item.model_key),
      knowledge_type: cleanText(item.knowledge_type),
      title: cleanText(item.title),
      summary: cleanText(item.summary),
      content_text: cleanText(item.content_text),
      content_json: item.content_json && typeof item.content_json === 'object' ? item.content_json : {},
      instructions: Array.isArray(item.instructions) ? item.instructions.slice(0, 20) : [],
      diagrams: Array.isArray(item.diagrams) ? item.diagrams.slice(0, 20) : [],
      warnings: Array.isArray(item.warnings) ? item.warnings.slice(0, 20) : [],
      approved_verbatim: item.approved_verbatim === true || Number(item.approved_verbatim || 0) === 1,
      source_visual_dna_id: item.source_visual_dna_id ? Number(item.source_visual_dna_id) : null
    }))
}

async function loadApprovedProductData(env, match, input) {
  if (!match?.sku) return { visual_dna: null, knowledge: [], warnings: [] }
  const headers = productCoreHeaders(env, input)
  const modelQuery = match.model_key ? `?model=${encodeURIComponent(match.model_key)}` : ''
  const knowledgeParams = new URLSearchParams({ status: 'approved', limit: '100' })
  if (match.model_key) knowledgeParams.set('model', match.model_key)
  const [dnaResult, knowledgeResult] = await Promise.all([
    fetchJson(env, `/api/product-core/products/${encodeURIComponent(match.sku)}/visual-dna${modelQuery}`, { headers }),
    fetchJson(env, `/api/product-core/products/${encodeURIComponent(match.sku)}/knowledge?${knowledgeParams.toString()}`, { headers })
  ])
  const warnings = []
  if (!dnaResult.ok && dnaResult.status !== 404) warnings.push(dnaResult.error)
  if (!knowledgeResult.ok) warnings.push(knowledgeResult.error)
  return {
    visual_dna: dnaResult.ok ? dnaResult.data?.visual_dna || null : null,
    knowledge: knowledgeResult.ok ? knowledgeRows(knowledgeResult.data) : [],
    warnings: uniqueTexts(warnings)
  }
}

async function recordUnmatched(env, context, input) {
  const result = await fetchJson(env, '/api/product-core/unmatched-candidates', {
    method: 'POST',
    headers: { ...productCoreHeaders(env, input), 'Content-Type': 'application/json' },
    body: {
      candidate_id: newChatId('unmatched'),
      channel: context.channel,
      shop_id: context.shop_id,
      conversation_id: context.conversation_id,
      message_id: context.message_id,
      customer_id: context.customer_id,
      raw_text: context.text,
      normalized_query: noAccent(context.text),
      extracted_sku: cleanText(input.sku || input.product_sku),
      extracted_model: cleanText(input.model || input.model_key),
      extracted_product_name: cleanText(input.product_name),
      confidence: context.best_confidence,
      suggested_matches: context.candidates,
      evidence: { images: context.images, threshold: context.threshold }
    }
  })
  return result.ok ? result.data?.candidate || null : { error: result.error }
}

function decideAnswerMode({ match, knowledge, technical, riskFlags }) {
  if (!match) return technical ? 'handoff' : 'ask_clarification'
  const verbatim = knowledge.filter(item =>
    item.approved_verbatim &&
    ['installation', 'wiring_diagram'].includes(item.knowledge_type) &&
    item.content_text
  )
  if (technical && verbatim.length) return 'approved_verbatim'
  if (technical) return 'handoff'
  if (!knowledge.length) return 'ask_clarification'
  if (riskFlags.includes('product_core_access_failed')) return 'handoff'
  return 'normal_draft'
}

export async function resolveProductContext(env, input = {}) {
  const conversationId = cleanText(input.conversation_id)
  const conversation = input.conversation || (conversationId ? await getConversationById(env, conversationId).catch(() => null) : null)
  const messages = Array.isArray(input.messages)
    ? input.messages
    : conversationId ? await listMessagesByConversation(env, conversationId, { limit: 20 }).catch(() => []) : []
  const text = customerText(messages, input)
  const images = customerImages(messages, input)
  const threshold = Math.max(Math.min(Number(input.match_threshold || env.CHAT_PRODUCT_MATCH_CONFIDENCE_THRESHOLD || DEFAULT_MATCH_THRESHOLD) || DEFAULT_MATCH_THRESHOLD, 0.99), 0.5)
  const hasProductHint = Boolean(text || input.sku || input.product_sku || input.model || input.model_key || input.product_name)
  const candidates = hasProductHint ? await loadProductCandidates(env, input, conversation, text) : []
  const best = candidates[0] || null
  const match = best && best.confidence >= threshold ? best : null
  const approvedData = await loadApprovedProductData(env, match, input)
  const technical = technicalQuestion(text)
  const riskFlags = []
  if (technical) riskFlags.push('technical_or_wiring_question')
  if (images.length) riskFlags.push('customer_image_present')
  if (!match) riskFlags.push('product_match_below_threshold')
  if (match && !approvedData.knowledge.length) riskFlags.push('approved_knowledge_missing')
  if (match && !approvedData.visual_dna) riskFlags.push('approved_visual_dna_missing')
  if (approvedData.warnings.some(item => /auth|forbidden|401|403/i.test(item))) riskFlags.push('product_core_access_failed')
  const answerMode = decideAnswerMode({ match, knowledge: approvedData.knowledge, technical, riskFlags })
  const context = {
    text,
    images,
    channel: normalizeChannel(conversation?.channel || input.channel),
    shop_id: cleanText(conversation?.shop_id || input.shop_id || input.shop),
    conversation_id: conversationId || cleanText(conversation?.id),
    message_id: cleanText(input.message_id || [...messages].reverse().find(item => item.sender_type === 'customer')?.id),
    customer_id: cleanText(conversation?.customer_id || input.customer_id),
    threshold,
    best_confidence: Number(best?.confidence || 0),
    candidates
  }
  const unmatchedCandidate = match ? null : await recordUnmatched(env, context, input)
  if (unmatchedCandidate?.error) riskFlags.push('unmatched_candidate_write_failed')
  const approvedVerbatim = approvedData.knowledge.filter(item =>
    item.approved_verbatim &&
    ['installation', 'wiring_diagram'].includes(item.knowledge_type) &&
    item.content_text
  )
  const approvedDiagrams = approvedVerbatim.flatMap(item =>
    item.diagrams.map(diagram => ({
      knowledge_id: item.id,
      knowledge_type: item.knowledge_type,
      diagram
    }))
  )
  return {
    ok: true,
    match: match ? {
      matched: true,
      product_key: match.product_key || `${match.sku}::${match.model_key}`,
      sku: match.sku,
      model_key: match.model_key,
      name: match.name,
      variation_name: match.variation_name,
      confidence: match.confidence,
      threshold
    } : {
      matched: false,
      confidence: Number(best?.confidence || 0),
      threshold
    },
    visual_dna: approvedData.visual_dna,
    approved_knowledge: approvedData.knowledge,
    approved_verbatim: approvedVerbatim,
    approved_diagrams: approvedDiagrams,
    risk_flags: uniqueTexts(riskFlags, 12),
    warnings: approvedData.warnings,
    answer_mode: answerMode,
    unmatched_candidate: unmatchedCandidate,
    candidates,
    input_snapshot: {
      text,
      images,
      channel: context.channel,
      shop_id: context.shop_id,
      conversation_id: context.conversation_id,
      message_id: context.message_id
    }
  }
}

export function formatProductContextForPrompt(context = {}) {
  if (!context?.match?.matched) {
    return 'Product Knowledge: chưa match được SKU/model đủ confidence. Phải hỏi thêm SKU/model hoặc ảnh rõ; không đoán sản phẩm.'
  }
  const knowledge = (context.approved_knowledge || []).slice(0, 12).map(item => {
    const mode = item.approved_verbatim ? 'NGUYÊN VĂN, KHÔNG PARAPHRASE' : 'được diễn giải trong phạm vi nội dung'
    return `- [${item.id}] ${item.knowledge_type} (${mode}): ${item.content_text || item.summary || item.title}`
  })
  return [
    `Product match: SKU ${context.match.sku}; model ${context.match.model_key || 'chưa rõ'}; confidence ${context.match.confidence}.`,
    knowledge.length ? `Approved Knowledge:\n${knowledge.join('\n')}` : 'Approved Knowledge: chưa có.',
    `Answer mode bắt buộc: ${context.answer_mode}.`,
    context.answer_mode === 'approved_verbatim'
      ? 'Chỉ dùng nguyên văn các block approved_verbatim; không thêm, rút gọn hoặc diễn giải lại hướng dẫn kỹ thuật/đấu điện.'
      : ''
  ].filter(Boolean).join('\n')
}

export function productContextControlledReply(context = {}) {
  if (context.answer_mode === 'approved_verbatim') {
    return (context.approved_verbatim || []).map(item => item.content_text).filter(Boolean).join('\n\n')
  }
  if (context.answer_mode === 'handoff') {
    return 'Dạ nội dung này liên quan đến lắp đặt hoặc đấu điện nhưng shop chưa có đủ tài liệu đã duyệt để hướng dẫn an toàn. Shop chuyển nhân viên kỹ thuật kiểm tra và phản hồi mình ạ.'
  }
  if (context.answer_mode === 'ask_clarification') {
    return context.input_snapshot?.images?.length
      ? 'Dạ mình gửi thêm giúp shop mã SKU/model trên sản phẩm hoặc ảnh rõ phần tem thông số để shop kiểm tra đúng tài liệu ạ.'
      : 'Dạ mình cho shop xin mã SKU/model hoặc ảnh rõ sản phẩm cần hỏi để shop kiểm tra đúng hướng dẫn ạ.'
  }
  return ''
}
