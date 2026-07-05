import {
  cleanText,
  newChatId,
  normalizeAttachments,
  normalizeChannel,
  normalizeStringArray
} from './message-normalize.js'
import { getConversationById, listMessagesByConversation } from './conversation-core.js'

const DEFAULT_CORE_API_BASE = 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
const CORE_TIMEOUT_MS = 5000
const DEFAULT_MATCH_THRESHOLD = 0.72
const SKU_PATTERN = /\b(?=[A-Z0-9._+-]*\d)[A-Z0-9][A-Z0-9._+-]{3,48}\b/gi
const BUNDLE_CONTENTS_TYPE = 'bundle_contents'
const VERBATIM_KNOWLEDGE_TYPES = new Set(['installation', 'wiring_diagram', 'safety_warning'])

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

function productReferenceIds(messages = [], input = {}) {
  return uniqueTexts([
    ...(Array.isArray(input.product_ids) ? input.product_ids : normalizeStringArray(input.product_ids)),
    input.product_id,
    input.platform_product_id,
    input.platform_item_id,
    input.item_id,
    ...messages.flatMap(item => normalizeStringArray(item.product_ids))
  ], 8)
}

function queryCandidates(text, input = {}, messages = []) {
  const skuMatches = cleanText(text).match(SKU_PATTERN) || []
  return uniqueTexts([
    input.sku,
    input.product_sku,
    input.model,
    input.model_key,
    input.product_name,
    ...productReferenceIds(messages, input),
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
    description: cleanText(product.description),
    platform: cleanText(product.platform),
    shop_id: cleanText(product.shop_id || product.shop),
    platform_product_id: cleanText(product.platform_product_id || product.platform_item_id || product.item_id || product.product_id),
    price: cleanText(product.price),
    stock: Number.isFinite(Number(product.stock)) ? Number(product.stock) : null,
    source: cleanText(product.source),
    source_confidence: cleanText(product.confidence)
  }
}

function productFactIntent(text = '', hasReference = false) {
  const normalized = noAccent(text)
  if (!normalized) return hasReference
  if (technicalQuestion(normalized)) return false
  if (/\b(khieu nai|tra hang|hoan hang|hoan tien|doi tra|huy don|bao hanh|boi thuong|den bu|zalo|facebook|sdt|so dien thoai|website|web|qr|ngan hang|chuyen khoan)\b/.test(normalized)) return false
  if (bundleOrIncludedQuestion(normalized)) return true
  if (sizeCompatibilityQuestion(normalized)) return true
  if (/\b(con hang|het hang|gia|bao nhieu|mau|size|kich thuoc|loai nao|combo|bo khong|ban le|ban kg|sp nay|san pham nay)\b/.test(normalized)) return true
  return hasReference && normalized.length <= 40
}

function bundleOrIncludedQuestion(text = '') {
  const normalized = noAccent(text)
  return /\b(kem|ban kem|co kem|trong bo|tron bo|day du bo|co bong|kem bong|kem bong den|kem remote|kem pin|kem phu kien|phu kien)\b/.test(normalized)
}

function sizeHintFromValues(...values) {
  for (const value of values) {
    const match = cleanText(value).match(/\b(\d{1,2}(?:[.,]\d+)?)\s*(mm|cm)(?:\b|x)/i)
    if (!match) continue
    return `${match[1].replace(',', '.')}${match[2].toLowerCase()}`
  }
  return ''
}

function sizeCompatibilityQuestion(text = '') {
  return /\b(mui khoan|lo khoan|khoan lo|tac ke nao|dung tac ke nao|co vua|kich co|size nao|dung co nao)\b/.test(noAccent(text))
}

function descriptionSnippet(description = '', text = '') {
  const lines = cleanText(description)
    .replace(/[•●]/g, '. ')
    .split(/[\r\n]+|(?<=[.!?])\s+/)
    .map(cleanText)
    .filter(line => line.length >= 12)
    .slice(0, 12)
  if (!lines.length) return ''
  const ranked = lines
    .map(line => ({
      line,
      score: overlapScore(text, line) + (sizeHintFromValues(line) ? 0.05 : 0)
    }))
    .sort((left, right) => right.score - left.score || right.line.length - left.line.length)
  return cleanText((ranked[0]?.line || lines[0])).slice(0, 220)
}

function splitLooseList(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return value.split(/\r?\n|[,;|]/g)
  return []
}

function uniqueItemList(values = [], limit = 20) {
  const seen = new Set()
  const result = []
  for (const value of values) {
    const text = cleanText(value, 200)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= limit) break
  }
  return result
}

function normalizeBundleFacts(value = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  return {
    fact_type: BUNDLE_CONTENTS_TYPE,
    included_items: uniqueItemList([
      ...splitLooseList(source.included_items),
      ...splitLooseList(source.included),
      ...splitLooseList(source.bundle_items)
    ]),
    excluded_items: uniqueItemList([
      ...splitLooseList(source.excluded_items),
      ...splitLooseList(source.excluded),
      ...splitLooseList(source.not_included)
    ]),
    operator_note: cleanText(source.operator_note || source.note || source.notes, 1000)
  }
}

function formatListText(items = []) {
  if (!items.length) return ''
  if (items.length === 1) return items[0]
  if (items.length === 2) return `${items[0]} và ${items[1]}`
  return `${items.slice(0, -1).join(', ')} và ${items[items.length - 1]}`
}

function bundleItemMatches(text = '', item = '') {
  const question = noAccent(text)
  const target = noAccent(item)
  if (!question || !target) return false
  if (question.includes(target)) return true
  const tokens = [...tokenSet(item)]
  if (!tokens.length) return false
  const strongTokens = tokens.filter(token => token.length >= 3)
  return (strongTokens.length ? strongTokens : tokens).every(token => question.includes(token))
}

function bundleFactForKnowledge(knowledge = []) {
  const row = knowledge.find(item => item.knowledge_type === BUNDLE_CONTENTS_TYPE)
  if (!row) return null
  const facts = normalizeBundleFacts(row.structured_facts || row.content_json)
  if (!facts.included_items.length && !facts.excluded_items.length && !facts.operator_note) return null
  return { knowledge_id: row.id, ...facts }
}

function bundleFactDecision(text = '', bundleFact = null) {
  if (!bundleFact || !bundleOrIncludedQuestion(text)) return null
  const included = bundleFact.included_items.find(item => bundleItemMatches(text, item))
  if (included) return { decision: 'included', item: included }
  const excluded = bundleFact.excluded_items.find(item => bundleItemMatches(text, item))
  if (excluded) return { decision: 'excluded', item: excluded }
  return null
}

function productFactReply(context = {}) {
  const text = noAccent(context.input_snapshot?.text || '')
  const name = cleanText(context.match?.variation_name || context.match?.name || 'sản phẩm này')
  const description = cleanText(context.match?.description)
  const sizeHint = sizeHintFromValues(
    context.match?.variation_name,
    context.match?.name,
    description,
    context.match?.sku,
    context.match?.model_key
  )
  const price = cleanText(context.match?.price)
  const stock = Number.isFinite(Number(context.match?.stock)) ? Number(context.match.stock) : null
  const listingSnippet = descriptionSnippet(description, text)
  if (bundleOrIncludedQuestion(text)) {
    const bundleFact = context.bundle_fact || null
    const bundleDecision = bundleFactDecision(text, bundleFact)
    if (bundleDecision?.decision === 'included') {
      return `Dạ mẫu ${name} có kèm ${bundleDecision.item} ạ.`
    }
    if (bundleDecision?.decision === 'excluded') {
      return `Dạ mẫu ${name} không kèm ${bundleDecision.item} ạ.`
    }
    if (bundleFact && (bundleFact.included_items.length || bundleFact.excluded_items.length)) {
      const parts = []
      if (bundleFact.included_items.length) parts.push(`gồm ${formatListText(bundleFact.included_items)}`)
      if (bundleFact.excluded_items.length) parts.push(`không kèm ${formatListText(bundleFact.excluded_items)}`)
      const note = cleanText(bundleFact.operator_note)
      return `Dạ mẫu ${name} ${parts.join('; ')}${note ? `. ${note}` : ''} ạ.`
    }
    return `Dạ shop đã xác định đúng mẫu ${name} rồi ạ. Shop đang kiểm tra lại đúng combo của mẫu này để báo chính xác ngay cho mình việc có kèm bóng đèn hoặc phụ kiện hay không ạ.`
  }
  if (sizeCompatibilityQuestion(text) && sizeHint) {
    return `Dạ mẫu ${name} là cỡ ${sizeHint}, đi với mũi khoan ${sizeHint} ạ.`
  }
  if (sizeCompatibilityQuestion(text) && listingSnippet) {
    return `Dạ mẫu ${name} theo mô tả hiện có: ${listingSnippet} ạ.`
  }
  if (/\b(gia|bao nhieu)\b/.test(text) && price) return `Dạ ${name} hiện trên hệ thống là ${price} ạ.`
  if (/\b(con hang|het hang)\b/.test(text) && stock !== null) {
    return stock > 0
      ? `Dạ ${name} hiện hệ thống vẫn đang còn hàng ạ.`
      : `Dạ ${name} hiện hệ thống đang báo hết hàng ạ.`
  }
  if (/\b(mau|size|kich thuoc|loai nao|combo|bo khong|ban le|ban kg)\b/.test(text)) {
    if (sizeHint) return `Dạ mẫu ${name} là cỡ ${sizeHint} ạ. Shop đang bám đúng mẫu này để hỗ trợ tiếp cho mình.`
    if (listingSnippet) return `Dạ mẫu ${name} theo mô tả hiện có: ${listingSnippet} ạ.`
    return `Dạ mình đang hỏi mẫu ${name} ạ. Shop hỗ trợ tiếp theo đúng mẫu này cho mình.`
  }
  if (listingSnippet) return `Dạ mẫu ${name} theo mô tả hiện có: ${listingSnippet} ạ.`
  return `Dạ đây là mẫu ${name} ạ. Mình cần shop kiểm tra thêm giá, tồn hay quy cách nào để shop hỗ trợ đúng ngay ạ?`
}

function confidenceFor(product, query, fullText) {
  const sku = noAccent(product.sku)
  const model = noAccent(product.model_key || product.variation_name)
  const platformProductId = noAccent(product.platform_product_id)
  const queryText = noAccent(query)
  const source = noAccent(product.source_confidence)
  if (sku && queryText === sku) return 0.99
  if (platformProductId && queryText === platformProductId) return 0.995
  if (sku && noAccent(fullText).includes(sku)) return model && noAccent(fullText).includes(model) ? 0.98 : 0.94
  if (platformProductId && noAccent(fullText).includes(platformProductId)) return 0.96
  const overlap = overlapScore(query, [product.sku, product.model_key, product.name, product.variation_name].filter(Boolean).join(' '))
  const sourceBoost = /confirmed|verified|core/.test(source) ? 0.08 : 0
  return Math.min(0.92, 0.45 + overlap * 0.4 + sourceBoost)
}

async function loadProductCandidates(env, input, conversation, text, messages = []) {
  const queries = queryCandidates(text, input, messages)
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
    const key = [candidate.product.sku, candidate.product.model_key, candidate.product.shop_id, candidate.product.platform_product_id].join('|')
    const confidence = confidenceFor(candidate.product, candidate.query, text)
    if (!key.trim() || (deduped.has(key) && deduped.get(key).confidence >= confidence)) continue
    deduped.set(key, { ...candidate.product, confidence })
  }
  return [...deduped.values()].sort((a, b) => b.confidence - a.confidence).slice(0, 5)
}

function installationOrWiringQuestion(text = '') {
  return /\b(dau dien|dau noi|dau day|noi day|so do|day dien|day nguon|nguon dien|220v|110v|lap dat|cuc am|cuc duong|relay|ro le|cong tac|mach dien)\b/i.test(noAccent(text))
}

function safetyQuestion(text = '') {
  return /\b(canh bao|nguy hiem|chay|no|chap dien|giat dien|an toan)\b/i.test(noAccent(text))
}

function technicalQuestion(text = '') {
  return installationOrWiringQuestion(text) || safetyQuestion(text)
}

function relevantVerbatimKnowledge(knowledge = [], text = '') {
  const wantsSafety = safetyQuestion(text)
  return knowledge.filter(item =>
    item.approved_verbatim &&
    VERBATIM_KNOWLEDGE_TYPES.has(item.knowledge_type) &&
    item.content_text &&
    (wantsSafety ? item.knowledge_type === 'safety_warning' : item.knowledge_type !== 'safety_warning')
  )
}

function knowledgeRows(data = {}) {
  return (Array.isArray(data.knowledge) ? data.knowledge : [])
    .filter(item => cleanText(item.approval_status).toLowerCase() === 'approved')
    .filter(item => !(item.is_stale === true || Number(item.is_stale || 0) === 1))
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
      structured_facts: item.structured_facts && typeof item.structured_facts === 'object' ? item.structured_facts : {},
      instructions: Array.isArray(item.instructions) ? item.instructions.slice(0, 20) : [],
      diagrams: Array.isArray(item.diagrams) ? item.diagrams.slice(0, 20) : [],
      warnings: Array.isArray(item.warnings) ? item.warnings.slice(0, 20) : [],
      approved_verbatim: item.approved_verbatim === true || Number(item.approved_verbatim || 0) === 1,
      source_visual_dna_id: item.source_visual_dna_id ? Number(item.source_visual_dna_id) : null,
      source_dna_version: cleanText(item.source_dna_version),
      is_stale: false
    }))
}

function modelLookupCandidates(match = {}, input = {}) {
  return uniqueTexts([
    match.model_key,
    input.model_key,
    input.model,
    input.platform_variation_id,
    input.variation_name,
    cleanText(input.sku || input.product_sku) === cleanText(match.sku) ? match.sku : '',
    match.sku
  ], 8)
}

async function loadVisualDnaForModels(env, headers, sku, modelCandidates = []) {
  const warnings = []
  for (const model of [...modelCandidates, '']) {
    const modelQuery = model ? `?model=${encodeURIComponent(model)}` : ''
    const result = await fetchJson(env, `/api/product-core/products/${encodeURIComponent(sku)}/visual-dna${modelQuery}`, { headers })
    if (result.ok) return { visual_dna: result.data?.visual_dna || null, warnings: [] }
    if (result.status !== 404) warnings.push(result.error)
  }
  return { visual_dna: null, warnings }
}

async function loadKnowledgeForModels(env, headers, sku, modelCandidates = []) {
  const warnings = []
  for (const model of [...modelCandidates, '']) {
    const params = new URLSearchParams({ status: 'approved', stale: '0', limit: '100' })
    if (model) params.set('model', model)
    const result = await fetchJson(env, `/api/product-core/products/${encodeURIComponent(sku)}/knowledge?${params.toString()}`, { headers })
    if (!result.ok) {
      warnings.push(result.error)
      continue
    }
    const knowledge = knowledgeRows(result.data)
    if (knowledge.length || !model) return { knowledge, warnings: [] }
  }
  return { knowledge: [], warnings }
}

async function loadApprovedProductData(env, match, input) {
  if (!match?.sku) return { visual_dna: null, knowledge: [], warnings: [] }
  const headers = productCoreHeaders(env, input)
  const models = modelLookupCandidates(match, input)
  const [dnaResult, knowledgeResult] = await Promise.all([
    loadVisualDnaForModels(env, headers, match.sku, models),
    loadKnowledgeForModels(env, headers, match.sku, models)
  ])
  return {
    visual_dna: dnaResult.visual_dna,
    knowledge: knowledgeResult.knowledge,
    warnings: uniqueTexts([...dnaResult.warnings, ...knowledgeResult.warnings])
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

function decideAnswerMode({ match, knowledge, technical, riskFlags, text, hasReference }) {
  if (!match) return technical ? 'handoff' : 'ask_clarification'
  if (riskFlags.includes('product_core_access_failed')) return 'handoff'
  const verbatim = relevantVerbatimKnowledge(knowledge, text)
  const bundleFact = bundleFactForKnowledge(knowledge)
  if (technical && verbatim.length) return 'approved_verbatim'
  if (technical) return 'handoff'
  if (bundleFact && bundleOrIncludedQuestion(text)) return 'product_core_fact'
  if (!knowledge.length && productFactIntent(text, hasReference)) return 'product_core_fact'
  if (!knowledge.length) return 'ask_clarification'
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
  const productRefs = productReferenceIds(messages, input)
  const threshold = Math.max(Math.min(Number(input.match_threshold || env.CHAT_PRODUCT_MATCH_CONFIDENCE_THRESHOLD || DEFAULT_MATCH_THRESHOLD) || DEFAULT_MATCH_THRESHOLD, 0.99), 0.5)
  const hasProductHint = Boolean(text || input.sku || input.product_sku || input.model || input.model_key || input.product_name)
  const candidates = hasProductHint || productRefs.length
    ? await loadProductCandidates(env, input, conversation, text, messages)
    : []
  const best = candidates[0] || null
  const match = best && best.confidence >= threshold ? best : null
  const approvedData = await loadApprovedProductData(env, match, input)
  const technical = technicalQuestion(text)
  const riskFlags = []
  if (technical) riskFlags.push('technical_or_wiring_question')
  if (images.length) riskFlags.push('customer_image_present')
  if (!match) riskFlags.push('product_match_below_threshold')
  if (approvedData.warnings.length) riskFlags.push('product_core_access_failed')
  const answerMode = decideAnswerMode({
    match,
    knowledge: approvedData.knowledge,
    technical,
    riskFlags,
    text,
    hasReference: productRefs.length > 0
  })
  if (match && !approvedData.knowledge.length && answerMode !== 'product_core_fact') riskFlags.push('approved_knowledge_missing')
  if (match && images.length && !approvedData.visual_dna) riskFlags.push('approved_visual_dna_missing')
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
  const approvedVerbatim = relevantVerbatimKnowledge(approvedData.knowledge, text)
  const approvedDiagrams = approvedVerbatim.flatMap(item =>
    item.diagrams.map(diagram => ({
      knowledge_id: item.id,
      knowledge_type: item.knowledge_type,
      diagram
    }))
  )
  const bundleFact = bundleFactForKnowledge(approvedData.knowledge)
  return {
    ok: true,
    match: match ? {
      matched: true,
      product_key: match.product_key || `${match.sku}::${match.model_key}`,
      sku: match.sku,
      model_key: match.model_key,
      name: match.name,
      variation_name: match.variation_name,
      description: match.description,
      confidence: match.confidence,
      price: match.price,
      stock: match.stock,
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
    bundle_fact: bundleFact,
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
  const listingDescription = cleanText(context.match?.description).slice(0, 800)
  const knowledge = (context.approved_knowledge || []).slice(0, 12).map(item => {
    const mode = item.approved_verbatim ? 'NGUYEN VAN, KHONG PARAPHRASE' : 'duoc dien giai trong pham vi noi dung'
    return `- [${item.id}] ${item.knowledge_type} (${mode}): ${item.content_text || item.summary || item.title}`
  })
  const bundleFact = context.bundle_fact
  return [
    `Product match: SKU ${context.match.sku}; model ${context.match.model_key || 'chua ro'}; confidence ${context.match.confidence}.`,
    knowledge.length ? `Approved Knowledge:\n${knowledge.join('\n')}` : 'Approved Knowledge: chua co.',
    !knowledge.length && listingDescription ? `Listing description: ${listingDescription}` : '',
    bundleFact ? `Bundle fact: included=${bundleFact.included_items.join(', ') || 'none'}; excluded=${bundleFact.excluded_items.join(', ') || 'none'}.` : '',
    `Answer mode bat buoc: ${context.answer_mode}.`,
    context.answer_mode === 'approved_verbatim'
      ? 'Chi dung nguyen van cac block approved_verbatim; khong them, rut gon hoac dien giai lai huong dan ky thuat/dau dien.'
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
  if (context.answer_mode === 'product_core_fact') {
    return productFactReply(context)
  }
  if (context.answer_mode === 'ask_clarification') {
    return context.input_snapshot?.images?.length
      ? 'Dạ mình gửi thêm giúp shop mã SKU/model trên sản phẩm hoặc ảnh rõ phần tem thông số để shop kiểm tra đúng tài liệu ạ.'
      : 'Dạ mình cho shop xin mã SKU/model hoặc ảnh rõ sản phẩm cần hỏi để shop kiểm tra đúng hướng dẫn ạ.'
  }
  return ''
}
